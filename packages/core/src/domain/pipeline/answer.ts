/**
 * Answer pipeline — composes query → buildMessages → llmProvider.generate
 * → extractCitations → R0.1 Answer envelope.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.4 + ADRs D1 + D3 + ECs:
 *  - Goal SMART (c): `answer().citations[0].chunk_id === retrievedChunks[0].id`
 *    when LLM follows marker discipline (stub provider does verbatim;
 *    openai provider follows system prompt instruction from T2.2).
 *  - EC-4 absorbed: when LLM emits ZERO markers in a non-empty corpus
 *    (compliance failure), `extractCitations` returns `[]` — answer
 *    returns valid R0.1 Answer with `citations: []` and NO throw.
 *  - EC-9 absorbed: trace_id uses `makeId('trc')` (3-char prefix within
 *    R0.1 IdSchema range 2-4); belt-and-suspenders via
 *    `AnswerSchema.parse()` at the boundary catches any malformed ID.
 *  - Error layering: `LlmProviderError` + `PipelineError` propagate
 *    UNWRAPPED so caller can inspect; other errors wrap in PipelineError.
 */

import { makeId } from 'looprag-contract/_shared';
import type { Answer, Confidence } from 'looprag-contract/answer';
import { AnswerSchema } from 'looprag-contract/answer';

import type { GenerateOptions, LlmResponse, Message } from '../llm-providers/types.js';

import { extractCitations } from './_internal/citations.js';
import { correctiveRetrieve } from './_internal/corrective-retrieve.js';
import { MAX_ROUNDS, searchesIn, searchFurther } from './_internal/further-search.js';
import { buildMessages } from './_internal/prompt.js';
import { isRefusal, refusalFor } from './_internal/refusal.js';
import { PipelineError } from './types.js';
import type { AnswerOptions, PipelineDeps } from './types.js';

/** EC-1: corrective instruction appended on the self-check regenerate pass so the
 * second attempt is meaningfully different from the (ungrounded) first. */
export const REGEN_CORRECTIVE_INSTRUCTION =
  'Your previous answer included claims not supported by the provided facts. ' +
  'Answer ONLY using the provided facts; omit anything unsupported.';

type Usage = LlmResponse['usage'];

function addUsage(a: Usage, b: Usage): Usage {
  if (a === undefined || b === undefined) return a ?? b;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export async function answerImpl(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): Promise<Answer> {
  const ansId = makeId('ans');
  const traceId = makeId('trc');
  const createdAt = new Date().toISOString();

  try {
    let chunks = await correctiveRetrieve(deps, question, opts);
    if (chunks.length === 0) {
      return AnswerSchema.parse({
        id: ansId,
        status: 'completed',
        answer: refusalFor(question),
        outcome: 'no_evidence',
        retrieved_chunks: [],
        trace_id: traceId,
        created_at: createdAt,
        updated_at: createdAt,
      } satisfies Partial<Answer>);
    }
    const generateOpts: GenerateOptions = {};
    if (opts.model !== undefined) generateOpts.model = opts.model;
    if (opts.temperature !== undefined) generateOpts.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) generateOpts.maxTokens = opts.maxTokens;
    if (opts.signal !== undefined) generateOpts.signal = opts.signal;
    // v9-M3 T2.2 (EC-1): the tenant is what makes the per-workspace circuit reachable.
    // Without this copy the provider always resolves the shared UNKNOWN_WORKSPACE key,
    // and ADR D2's per-tenant breaker degrades — silently, and while still compiling —
    // into the global breaker D2 explicitly rejected.
    if (opts.workspaceId !== undefined) generateOpts.workspaceId = opts.workspaceId;

    let llmResult: LlmResponse | undefined;
    // What the rounds that only asked for a search used, so that the caller sees the whole cost.
    let spent: LlmResponse['usage'];
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const reply = await deps.llmProvider.generate(buildMessages(question, chunks, true).messages, generateOpts);
      spent = addUsage(spent, reply.usage);
      const searches = searchesIn(reply.text);
      if (searches === undefined) {
        llmResult = reply;
        break;
      }
      const more = await searchFurther(deps, chunks, searches, opts);
      if (more === undefined) break;
      chunks = more;
    }
    const { messages, shortIdMap } = buildMessages(question, chunks);
    if (llmResult === undefined) {
      llmResult = await deps.llmProvider.generate(messages, generateOpts);
      spent = addUsage(spent, llmResult.usage);
    }
    // EC-4 absorbed: when LLM emits no markers, citations is []; no throw.
    let finalText = llmResult.text;
    let citations = extractCitations(finalText, shortIdMap);
    // M5: token ledger — every call that wrote or looked for this answer.
    let usage = spent;

    // M0 self-rag-self-check: grade groundedness → set confidence; regen once
    // when ungrounded (with a corrective instruction, EC-1). Fail-soft (ADR D3):
    // a grader/regen failure leaves confidence unset and never fails the answer.
    let confidence: Confidence | undefined;
    if (opts.self_check === true && deps.grader !== undefined && !isRefusal(finalText)) {
      // v9-M3 review F-wire-3: the tenant rides into the critique calls too. Without it
      // the grader/rewriter resolved the shared `openai:__unknown__` circuit while the
      // completion above resolved a per-workspace one, so one noisy tenant could open the
      // shared circuit and deny grading to every other — ADR D2's counter-example.
      const gradeOpts = {
        question,
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
      };
      try {
        if (await deps.grader.gradeGroundedness(finalText, chunks, gradeOpts)) {
          confidence = 'high';
        } else {
          // EC-1: regenerate with a corrective faithfulness instruction so the
          // second attempt differs meaningfully from the first.
          const regenMessages: Message[] = [
            ...messages,
            { role: 'system', content: REGEN_CORRECTIVE_INSTRUCTION },
          ];
          const regen = await deps.llmProvider.generate(regenMessages, generateOpts);
          finalText = regen.text;
          usage = addUsage(usage, regen.usage);
          citations = extractCitations(finalText, shortIdMap); // EC-3: re-extract
          if (!isRefusal(finalText)) {
            confidence = (await deps.grader.gradeGroundedness(finalText, chunks, gradeOpts)) ? 'medium' : 'low';
          }
        }
      } catch (graderErr) {
        // An aborted request must REJECT, not silently return a confidence-less
        // answer (plan failure-scenario row 3) — re-throw abort; fail-soft only
        // on genuine grader/regen failures (ADR D3).
        if (graderErr instanceof Error && graderErr.name === 'AbortError') throw graderErr;
        // fail-soft: keep the first answer, leave confidence unset.
      }
    }

    const refused = isRefusal(finalText);
    const answer: Answer = {
      id: ansId,
      status: 'completed',
      answer: refused ? refusalFor(question) : finalText,
      outcome: refused ? 'no_evidence' : 'answered',
      citations: refused ? [] : citations,
      retrieved_chunks: chunks,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(usage !== undefined
        ? {
            usage: {
              prompt_tokens: usage.promptTokens,
              completion_tokens: usage.completionTokens,
              total_tokens: usage.totalTokens,
            },
          }
        : {}),
      trace_id: traceId,
      created_at: createdAt,
      updated_at: createdAt,
    };
    // Belt-and-suspenders: validate against R0.1 schema at the boundary
    // (defense-in-depth per Unbreakable Rule 8 + EC-9 trace_id format
    // belt-and-suspenders).
    return AnswerSchema.parse(answer);
  } catch (e) {
    // R4.1.5 /review pass-1 F-dom-dp-1/2 absorption — allowlist extended
    // to pass through `EmbedderError` + `RetrieverError` unwrapped so api
    // consumers can map them to typed HTTP status codes (handlers/answers.ts
    // ADR D3 mandate: EmbedderError → 503 embedder_unavailable + Retry-After;
    // RetrieverError → 503/422 via infra classifier). Without this, the api
    // sees only `PipelineError` and returns 422 `answer_failed` for what is
    // genuinely a 503 transient embedder/pgvector failure — wrong status
    // code, lost retry hint. Closes /review pass-1 HIGH cluster.
    if (
      e instanceof Error &&
      (e.name === 'PipelineError' ||
        e.name === 'LlmProviderError' ||
        e.name === 'EmbedderError' ||
        e.name === 'RetrieverError' ||
        // v9-M3 T2.2: a SHED call is not a pipeline failure. Wrapped in PipelineError it
        // becomes a 422 `answer_failed` at the boundary — telling the caller its request
        // was invalid when the truth is "we declined to ask the provider; back off".
        e.name === 'BreakerOpenError')
    ) {
      throw e;
    }
    throw new PipelineError('answer pipeline failed', e, { question, ansId });
  }
}
