/**
 * Scores of the answers the product gives, one set per language.
 *
 * Pure: the runner (`run-answers.ts`) asks the questions and calls the judge; this module reads the
 * answers, adds up the verdicts and compares two runs.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

import { mean, mrr, recallAtK } from '../src/domain/eval/index.js';
import { extractCitations, formatChunksForPrompt } from '../src/domain/pipeline/_internal/citations.js';
import { REFUSAL_ANSWER } from '../src/domain/pipeline/_internal/prompt.js';

/** A piece of an answer and the passages it cites. */
export interface Claim {
  readonly text: string;
  readonly passages: readonly ScoredChunk[];
}

/** What the run learned about one question. */
export interface AnswerCase {
  readonly id: string;
  readonly question: string;
  /** Documents that hold the answer. Empty when no document does. */
  readonly documents: readonly string[];
  /** Documents of the passages the search returned, best first. */
  readonly retrieved: readonly string[];
  readonly answer: string;
  readonly refused: boolean;
  /** Whether the judge found the answer correct; `null` when no document answers the question. */
  readonly correct: boolean | null;
  /** What `self_check` says of the whole answer and every passage. `null` for a refusal. */
  readonly grounded: boolean | null;
  /** How long that check took, in milliseconds. */
  readonly check_ms: number | null;
  readonly claims: readonly { readonly text: string; readonly passages: readonly string[]; readonly supported: boolean }[];
}

export interface AnswerScores {
  /** Share of the documents with the answer that the search returned. */
  readonly recall_at_k: number;
  readonly mrr: number;
  /** Share of the questions with an answer that were answered correctly. A refusal is not correct. */
  readonly answered_correctly: number;
  /** Share of the claims that the cited passage supports. A claim that cites nothing counts against. */
  readonly claims_supported: number;
  /** Share of the questions with no answer in the documents that were refused. */
  readonly refused_without_answer: number;
  readonly counts: {
    readonly with_answer: number;
    readonly correct: number;
    readonly wrongly_refused: number;
    readonly without_answer: number;
    readonly refused: number;
    readonly claims: number;
    readonly supported: number;
    /** Claims that cite nothing. They count as not supported. */
    readonly uncited: number;
    readonly answers: number;
    /** Answers with no citation at all, whose reader has nothing to check them against. */
    readonly answers_without_source: number;
    /** Correct answers that `self_check` finds grounded. The others would show a low confidence. */
    readonly correct_grounded: number;
    /** Answers that are not correct, or that no document supports, and how many of them it finds grounded. */
    readonly wrong: number;
    readonly wrong_grounded: number;
  };
}

export interface AnswerReport {
  readonly k: number;
  readonly languages: Readonly<Record<string, AnswerScores>>;
}

type Metric = Exclude<keyof AnswerScores, 'counts'>;

/**
 * How far a score may drop before the run fails. The model does not repeat itself: between runs of
 * the same code that asked each question once, the right answers moved by up to 7 points and the
 * supported claims by up to 18. Asking three times narrows that. The search and the refusals of
 * questions with no answer did not move.
 */
const TOLERATED_DROP: Readonly<Record<Metric, number>> = {
  recall_at_k: 0.05,
  mrr: 0.05,
  answered_correctly: 0.1,
  claims_supported: 0.2,
  refused_without_answer: 0.1,
};

export interface AnswerRegression {
  readonly language: string;
  readonly metric: Metric;
  readonly baseline: number;
  readonly current: number;
}

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z]+/gu, ' ').trim();

/**
 * Whether the answer is the refusal the prompt asks for. A refusal in other words does not count:
 * whoever reads the API has only this sentence to recognize one.
 */
export function isRefusal(answer: string): boolean {
  return letters(answer) === letters(REFUSAL_ANSWER);
}

const MARKER = String.raw`\[[a-z0-9_]{7,8}\]`;
const MARKERS_AFTER_STOP = new RegExp(String.raw`([.!?])((?:\s*${MARKER})+)`, 'giu');
const LINE_OF_MARKERS = new RegExp(String.raw`\s*\n\s*((?:${MARKER}[ \t]*)+)(?=\n|$)`, 'giu');
const ANY_MARKER = new RegExp(MARKER, 'giu');

/**
 * Cut an answer into claims. A claim is one sentence with the passages it cites. A sentence that
 * cites nothing belongs to the next one that does, in the same line, because readers take a
 * citation as covering what comes before it.
 */
export function claimsOf(answer: string, retrieved: readonly ScoredChunk[], language: string): Claim[] {
  const { shortIdMap } = formatChunksForPrompt([...retrieved]);
  const byId = new Map(retrieved.map((chunk) => [chunk.id, chunk]));
  const sentences = new Intl.Segmenter(language, { granularity: 'sentence' });
  const claims: Claim[] = [];

  for (const line of answer.replace(LINE_OF_MARKERS, ' $1').split('\n')) {
    let pending = '';
    const flush = (): void => {
      const passages = extractCitations(pending, shortIdMap).flatMap((c) => byId.get(c.chunk_id) ?? []);
      const text = pending.replace(ANY_MARKER, '').replace(/\s+([.,;:])/gu, '$1').replace(/\s+/gu, ' ').trim();
      pending = '';
      const introducesList = text.endsWith(':') && passages.length === 0;
      if (/[\p{L}\p{N}]/u.test(text) && !introducesList) claims.push({ text, passages });
    };
    // "Up to 5 days. [abc1234] They expire." cites after the full stop: bring the marker inside.
    for (const { segment } of sentences.segment(line.replace(MARKERS_AFTER_STOP, '$2$1'))) {
      pending += segment;
      if (extractCitations(pending, shortIdMap).length > 0) flush();
    }
    flush();
  }
  return claims;
}

const share = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);

export function scoreAnswers(cases: readonly AnswerCase[], k: number): AnswerScores {
  const withAnswer = cases.filter((c) => c.documents.length > 0);
  const withoutAnswer = cases.filter((c) => c.documents.length === 0);
  const claims = cases.flatMap((c) => c.claims);
  const answers = cases.filter((c) => !c.refused);
  const wrong = answers.filter((c) => c.correct !== true);
  const counts = {
    with_answer: withAnswer.length,
    correct: withAnswer.filter((c) => c.correct === true).length,
    wrongly_refused: withAnswer.filter((c) => c.refused).length,
    without_answer: withoutAnswer.length,
    refused: withoutAnswer.filter((c) => c.refused).length,
    claims: claims.length,
    supported: claims.filter((c) => c.supported).length,
    uncited: claims.filter((c) => c.passages.length === 0).length,
    answers: answers.length,
    answers_without_source: answers.filter((c) => c.claims.every((x) => x.passages.length === 0)).length,
    correct_grounded: withAnswer.filter((c) => c.correct === true && c.grounded === true).length,
    wrong: wrong.length,
    wrong_grounded: wrong.filter((c) => c.grounded === true).length,
  };
  return {
    recall_at_k: mean(withAnswer.map((c) => recallAtK(c.retrieved, c.documents, k))),
    mrr: mean(withAnswer.map((c) => mrr(c.retrieved, c.documents))),
    answered_correctly: share(counts.correct, counts.with_answer),
    claims_supported: share(counts.supported, counts.claims),
    refused_without_answer: share(counts.refused, counts.without_answer),
    counts,
  };
}

export function findRegressions(current: AnswerReport, baseline: AnswerReport): AnswerRegression[] {
  if (current.k !== baseline.k) {
    throw new Error(`the baseline was measured at k=${baseline.k} and this run at k=${current.k}`);
  }
  return Object.entries(baseline.languages).flatMap(([language, before]) => {
    const now = current.languages[language];
    if (now === undefined) throw new Error(`the baseline has scores for '${language}' and this run does not`);
    return (Object.keys(TOLERATED_DROP) as Metric[])
      .filter((metric) => before[metric] - now[metric] > TOLERATED_DROP[metric] + 1e-9)
      .map((metric) => ({ language, metric, baseline: before[metric], current: now[metric] }));
  });
}

/** The same claims read by the judge and by a second reader, whose verdict is the reference. */
export interface Agreement {
  readonly labelled: number;
  readonly agreed: number;
  /** The judge accepted a claim that the reader rejected. */
  readonly judge_too_lenient: number;
  /** The judge rejected a claim that the reader accepted. */
  readonly judge_too_strict: number;
  /**
   * Cohen's kappa: the agreement beyond what chance gives. `null` when it has no value, which is
   * when nothing is labelled or when both gave the same verdict to every claim.
   */
  readonly kappa: number | null;
}

export function compareWithReader(pairs: readonly { readonly judge: boolean; readonly reader: boolean }[]): Agreement {
  const count = (judge: boolean, reader: boolean): number =>
    pairs.filter((p) => p.judge === judge && p.reader === reader).length;
  const n = pairs.length;
  const yes = count(true, true);
  const no = count(false, false);
  const lenient = count(true, false);
  const strict = count(false, true);
  const observed = share(yes + no, n);
  const byChance = share((yes + lenient) * (yes + strict) + (no + strict) * (no + lenient), n * n);
  return {
    labelled: n,
    agreed: yes + no,
    judge_too_lenient: lenient,
    judge_too_strict: strict,
    kappa: n === 0 || byChance === 1 ? null : (observed - byChance) / (1 - byChance),
  };
}
