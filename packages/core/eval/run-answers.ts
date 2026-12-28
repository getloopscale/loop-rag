/**
 * Measures the answers of the product, in each language of the question set.
 *
 * The set (`fixtures/answers-v1`) holds the documents of a company that does not exist, so a right
 * answer can only come from them, and questions that touch those documents without being answered
 * there. The documents are stored and the questions answered by the pipeline of the API, with its
 * defaults. The judge is the grader behind `self_check`, so its agreement with another reader also
 * says how far the `confidence` of an answer can be trusted.
 *
 * `pnpm --filter looprag-core eval:answers` needs `LOOPRAG_PG_URI`, with the schema applied, and
 * `OPENAI_API_KEY`. Every run is paid.
 *
 * To try a change before making it, `LOOPRAG_EVAL_SYSTEM_PROMPT` and `LOOPRAG_EVAL_ANSWER_MODEL`
 * replace the prompt and the model of the answers, and `LOOPRAG_EVAL_REASONING_EFFORT` sets how much
 * a reasoning model thinks. Such a run is not compared with the baseline.
 * `LOOPRAG_EVAL_ANSWER_SET=answers-holdout` asks other questions about other documents: use it to
 * confirm a change that was chosen with the first set, and do not tune with it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeId } from 'looprag-contract/_shared';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { Pool } from 'pg';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '../src/domain/chunkers/index.js';
import type { Embedder } from '../src/domain/embedders/index.js';
import { createLlmGrader } from '../src/domain/graders/index.js';
import { OPENAI_DEFAULT_MODEL, type LlmProvider, type OpenAIChatClient } from '../src/domain/llm-providers/index.js';
import { createTxtLoader } from '../src/domain/loaders/index.js';
import { createAnswerPipeline } from '../src/domain/pipeline/index.js';
import { createVectorRetriever } from '../src/domain/retrievers/index.js';
import { tenantScopedPool, withWorkspaceScope } from '../src/infrastructure/db/tenant-isolation.js';

import {
  claimsOf,
  compareWithReader,
  findRegressions,
  scoreAnswers,
  type Agreement,
  type AnswerCase,
  type AnswerReport,
} from './answer-scores.js';
import { measuredClient, renderCalls, type ModelCall } from './measured-client.js';

/** The number of passages `POST /v1/answers` uses when the caller does not say. */
const TOP_K = 5;

/** From this grade on, of 1 to 5, the prompt of the judge calls an answer correct. */
const CORRECT_FROM = 4;

/** How many times each question is asked, because one answer of the model says little. */
const ATTEMPTS = 3;

const WORKSPACE_ID = 'ws_eval_answers';

export interface AnswerSet {
  readonly language: string;
  readonly documents: readonly { readonly id: string; readonly title: string; readonly text: string }[];
  readonly questions: readonly {
    readonly id: string;
    readonly question: string;
    /** Documents that hold the answer. Empty when no document does. */
    readonly documents: readonly string[];
    /** The right answer, or `null` when no document has it. */
    readonly answer: string | null;
  }[];
}

/** A claim with the passages it cites, and whether a reader other than the judge says they support it. */
export interface ReferenceLabel {
  readonly id: string;
  readonly language: string;
  readonly question: string;
  readonly claim: string;
  readonly passages: readonly string[];
  /** `null` until someone reads it. */
  readonly supported: boolean | null;
  /** The person, or the model, that gave the verdict. The report names it. */
  readonly labelled_by: string | null;
}

export interface LabelledAgreement extends Agreement {
  readonly labelled_by: readonly string[];
  readonly disagreements: readonly { readonly label: ReferenceLabel; readonly judge: boolean }[];
}

/** Refuse a set that would give a wrong score instead of an error. */
export function checkAnswerSet(set: AnswerSet): AnswerSet {
  const documents = new Set(set.documents.map((d) => d.id));
  for (const q of set.questions) {
    const unknown = q.documents.find((id) => !documents.has(id));
    if (unknown !== undefined) {
      throw new Error(`question '${q.id}' (${set.language}) names the document '${unknown}', which is not in the set`);
    }
    if ((q.answer === null) !== (q.documents.length === 0)) {
      throw new Error(`question '${q.id}' (${set.language}) needs both an answer and its documents, or neither`);
    }
  }
  return set;
}

/** The model that checks the claims: the one of the product, or one to try. */
export function judgeModel(): string {
  return process.env['LOOPRAG_EVAL_JUDGE_MODEL'] || OPENAI_DEFAULT_MODEL;
}

export interface AnswerEvalDeps {
  readonly pool: Pool;
  readonly embedder: Embedder;
  readonly llmProvider: LlmProvider;
  readonly judge: LlmProvider;
}

/** The same model under another system prompt. */
export function withSystemPrompt(inner: LlmProvider, prompt: string): LlmProvider {
  return {
    ...inner,
    generate: (messages, opts) =>
      inner.generate(
        messages.map((m) => (m.role === 'system' ? { ...m, content: prompt } : m)),
        opts,
      ),
  };
}

const asPassages = (texts: readonly string[]): ScoredChunk[] => texts.map((text) => ({ text }) as ScoredChunk);

/** Store the documents of one language, ask its questions and judge the answers. */
export async function askQuestions(deps: AnswerEvalDeps, set: AnswerSet): Promise<AnswerCase[]> {
  const grader = createLlmGrader(deps.judge, { groundednessModel: judgeModel() });
  const gradeCorrectness = grader.gradeCorrectness?.bind(grader);
  if (gradeCorrectness === undefined) throw new Error('the judge cannot grade the correctness of an answer');

  // No `(id)` after ON CONFLICT: attempts that start together also collide on the unique name.
  await deps.pool.query(`INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING`, [
    WORKSPACE_ID,
  ]);
  const pool = tenantScopedPool(deps.pool);

  return withWorkspaceScope(WORKSPACE_ID, async () => {
    const collection = makeId('col');
    await pool.query(
      `INSERT INTO collections (id, workspace_id, name, description, is_default) VALUES ($1, $2, $1, '', false)`,
      [collection, WORKSPACE_ID],
    );
    try {
      const pipeline = createAnswerPipeline({
        pool,
        loader: createTxtLoader(),
        chunker: createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() }),
        embedder: deps.embedder,
        retriever: createVectorRetriever({ pool, embedder: deps.embedder }),
        llmProvider: deps.llmProvider,
      });

      const names = new Map<string, string>();
      for (const document of set.documents) {
        const id = makeId('doc');
        names.set(id, document.id);
        await pool.query(
          `INSERT INTO documents (id, workspace_id, collection_id, status, current_step, name, source_type)
           VALUES ($1, $2, $3, 'processing', 'parse', $4, 'text')`,
          [id, WORKSPACE_ID, collection, document.title],
        );
        await pipeline.ingest({ source: Buffer.from(document.text), doc_id: id, collection_id: collection, name: document.title });
      }

      const cases: AnswerCase[] = [];
      for (const q of set.questions) {
        const reply = await pipeline.answer(q.question, { top_k: TOP_K, collection, workspaceId: WORKSPACE_ID });
        const answer = reply.answer ?? '';
        const retrieved = reply.retrieved_chunks ?? [];
        const refused = reply.outcome === 'no_evidence';

        const claims: AnswerCase['claims'][number][] = [];
        for (const claim of refused ? [] : claimsOf(answer, retrieved, set.language)) {
          claims.push({
            text: claim.text,
            passages: claim.passages.map((p) => p.text),
            supported: await grader.gradeGroundedness(claim.text, claim.passages, { question: q.question }),
          });
        }
        // The same input as `self_check` in the pipeline.
        const started = performance.now();
        const grounded = refused ? null : await grader.gradeGroundedness(answer, retrieved, { question: q.question });
        const check_ms = refused ? null : Math.round(performance.now() - started);
        cases.push({
          id: q.id,
          question: q.question,
          documents: q.documents,
          retrieved: [...new Set(retrieved.map((c) => names.get(c.document_id) ?? c.document_id))],
          answer,
          refused,
          correct:
            q.answer === null
              ? null
              : !refused && (await gradeCorrectness(q.question, answer, q.answer)) >= CORRECT_FROM,
          grounded,
          check_ms,
          claims,
        });
      }
      return cases;
    } finally {
      await pool.query(`DELETE FROM documents WHERE collection_id = $1`, [collection]);
      await pool.query(`DELETE FROM collections WHERE id = $1`, [collection]);
    }
  });
}

/** Ask the judge about the labelled claims, and compare the two verdicts. */
export async function judgeLabelledClaims(judge: LlmProvider, labels: readonly ReferenceLabel[]): Promise<LabelledAgreement> {
  const grader = createLlmGrader(judge, { groundednessModel: judgeModel() });
  const pairs: { judge: boolean; reader: boolean }[] = [];
  const readers = new Set<string>();
  const disagreements: { label: ReferenceLabel; judge: boolean }[] = [];
  const read = labels.filter((label) => label.supported !== null);
  for (const label of read) {
    if (!label.labelled_by) throw new Error(`the label ${label.language}/${label.id} does not say who gave it`);
    readers.add(label.labelled_by);
  }
  const verdicts = await Promise.all(read.map((label) => grader.gradeGroundedness(label.claim, asPassages(label.passages), { question: label.question })));
  read.forEach((label, i) => {
    const verdict = verdicts[i]!;
    pairs.push({ judge: verdict, reader: label.supported === true });
    if (verdict !== label.supported) disagreements.push({ label, judge: verdict });
  });
  return { ...compareWithReader(pairs), labelled_by: [...readers].sort(), disagreements };
}

const ratio = (part: number, whole: number): string =>
  whole === 0 ? 'none' : `${part} of ${whole} (${Math.round((100 * part) / whole)}%)`;

/** The report a person reads, in Markdown. */
export function renderReport(
  report: AnswerReport,
  agreement: LabelledAgreement,
  cases: Readonly<Record<string, readonly AnswerCase[]>>,
): string {
  const lines = [
    '## Answers',
    '',
    '| Language | Recall@' + String(report.k) + ' | MRR | Answered correctly | Wrongly refused | Refused when there is no answer | Claims the cited passage supports | Claims without a citation | Answers without a source | Correct answers the check accepts | Wrong answers the check accepts |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...Object.entries(report.languages).map(([language, s]) => {
      const c = s.counts;
      return `| ${language} | ${s.recall_at_k.toFixed(3)} | ${s.mrr.toFixed(3)} | ${ratio(c.correct, c.with_answer)} | ${ratio(c.wrongly_refused, c.with_answer)} | ${ratio(c.refused, c.without_answer)} | ${ratio(c.supported, c.claims)} | ${ratio(c.uncited, c.claims)} | ${ratio(c.answers_without_source, c.answers)} | ${ratio(c.correct_grounded, c.correct)} | ${ratio(c.wrong_grounded, c.wrong)} |`;
    }),
    '',
    '### Judge against a second reader',
    '',
    agreement.labelled === 0
      ? 'No claim is labelled yet, so nothing says how far the scores of the judge can be trusted.'
      : `Labelled by ${agreement.labelled_by.join(', ')}. They agree on ${ratio(agreement.agreed, agreement.labelled)} claims (kappa ${agreement.kappa?.toFixed(2) ?? 'has no value: one verdict only'}). ` +
        `The judge accepted ${agreement.judge_too_lenient} that the reader rejected, and rejected ${agreement.judge_too_strict} that the reader accepted.`,
    ...agreement.disagreements.map(
      ({ label, judge }) => `- ${label.language}, ${label.id}: the judge ${judge ? 'accepted' : 'rejected'} ${JSON.stringify(label.claim)}`,
    ),
  ];

  const wrong = Object.entries(cases).flatMap(([language, list]) =>
    [...new Set(list.map((c) => c.id))].flatMap((id) => {
      const attempts = list.filter((c) => c.id === id);
      const problems: readonly (readonly [string, readonly AnswerCase[]])[] = [
        ['answered without a source', attempts.filter((c) => c.documents.length === 0 && !c.refused)],
        ['wrongly refused', attempts.filter((c) => c.documents.length > 0 && c.refused)],
        ['not correct', attempts.filter((c) => c.correct === false && !c.refused)],
        ['correct and rejected by the check', attempts.filter((c) => c.correct === true && c.grounded === false)],
        ['with an unsupported claim', attempts.filter((c) => c.claims.some((x) => !x.supported))],
      ];
      const found = problems.filter(([, seen]) => seen.length > 0);
      if (found.length === 0) return [];
      const why = found.map(([name, seen]) => `${name} ${seen.length} of ${attempts.length}`).join(', ');
      return [`- ${language}, ${id}: ${why}. ${JSON.stringify(found[0]![1][0]!.answer)}`];
    }),
  );
  if (wrong.length > 0) lines.push('', '### To look at', '', ...wrong);
  return `${lines.join('\n')}\n`;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

async function main(): Promise<void> {
  const pgUri = process.env['LOOPRAG_PG_URI'];
  if (!pgUri) throw new Error('LOOPRAG_PG_URI is not set: start pgvector and export the connection string');
  const apiKey = process.env['OPENAI_API_KEY'];
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set: this run needs a real model');

  const setName = process.env['LOOPRAG_EVAL_ANSWER_SET'] || 'answers-v1';
  const prompt = process.env['LOOPRAG_EVAL_SYSTEM_PROMPT'];
  const answerModel = process.env['LOOPRAG_EVAL_ANSWER_MODEL'];
  const fixtures = fileURLToPath(new URL(`./fixtures/${setName}`, import.meta.url));
  const baselinePath = fileURLToPath(new URL(`./baselines/${setName}.json`, import.meta.url));
  const outputDir = process.env['LOOPRAG_EVAL_OUTPUT_DIR'];
  const sets = ['en', 'pt'].map((name) => checkAnswerSet(readJson<AnswerSet>(join(fixtures, `${name}.json`))));
  const labels = readJson<ReferenceLabel[]>(fileURLToPath(new URL('./fixtures/answers-v1/reference-labels.json', import.meta.url)));

  const { default: pg } = await import('pg');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');
  const { createOpenAILlmProvider } = await import('../src/domain/llm-providers/index.js');
  const { withLlmTimeout } = await import('./with-llm-timeout.js');

  const { default: OpenAI } = await import('openai');

  const reasoningEffort = process.env['LOOPRAG_EVAL_REASONING_EFFORT'];
  const calls = { answers: [] as ModelCall[], judge: [] as ModelCall[] };
  const openai = new OpenAI({ apiKey }) as unknown as OpenAIChatClient;
  const triedJudge = process.env['LOOPRAG_EVAL_JUDGE_MODEL'];
  const pool = new pg.Pool({ connectionString: pgUri });
  try {
    const judge = withLlmTimeout(createOpenAILlmProvider({
        apiKey,
        client: measuredClient(openai, calls.judge),
        ...(triedJudge ? { model: triedJudge } : {}),
      }), 60_000);
    const answers = withLlmTimeout(
      createOpenAILlmProvider({
        apiKey,
        client: measuredClient(openai, calls.answers, reasoningEffort),
        ...(answerModel ? { model: answerModel } : {}),
      }),
      60_000,
    );
    const deps = {
      pool,
      embedder: createOpenAIEmbedder(),
      llmProvider: prompt ? withSystemPrompt(answers, prompt) : answers,
      judge,
    };
    const [agreement, ...answered] = await Promise.all([
      judgeLabelledClaims(judge, labels),
      ...sets.map(async (set) => {
        const attempts = Array.from({ length: ATTEMPTS }, () => askQuestions(deps, set));
        return [set.language, (await Promise.all(attempts)).flat()] as const;
      }),
    ]);
    const cases = Object.fromEntries(answered);
    const report: AnswerReport = {
      k: TOP_K,
      languages: Object.fromEntries(answered.map(([language, list]) => [language, scoreAnswers(list, TOP_K)])),
    };

    const text = `${renderReport(report, agreement, cases)}\n${renderCalls(calls)}`;
    process.stdout.write(text);
    if (outputDir) {
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(join(outputDir, 'report.md'), text);
      writeJson(join(outputDir, 'scores.json'), report);
      writeJson(join(outputDir, 'cases.json'), cases);
    }

    if (prompt || answerModel || reasoningEffort) return;
    if (!existsSync(baselinePath) || process.env['LOOPRAG_EVAL_UPDATE_BASELINE'] === '1') {
      writeJson(baselinePath, report);
      process.stderr.write(`wrote ${baselinePath}: commit it, or the next run has nothing to compare with\n`);
      return;
    }
    const regressions = findRegressions(report, readJson<AnswerReport>(baselinePath));
    for (const r of regressions) {
      process.stderr.write(`${r.language} ${r.metric} dropped from ${r.baseline.toFixed(3)} to ${r.current.toFixed(3)}\n`);
    }
    if (regressions.length > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
