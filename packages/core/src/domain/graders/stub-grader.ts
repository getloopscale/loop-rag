/**
 * Deterministic stub grader (M0) — for CI/dev + unit tests. Returns a configured
 * verdict with no I/O, so the pipeline self-check is testable without an LLM.
 * Honors the real grader contract: empty chunks → not grounded.
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import type { Grader } from './types.js';

export interface StubGraderOptions {
  /** Verdict returned by `gradeGroundedness` (when chunks present). Default true. */
  readonly grounded?: boolean;
  /** When set, the Nth `gradeGroundedness` call returns this verdict instead of
   * `grounded` (models "ungrounded then grounded after regen"). */
  readonly sequence?: readonly boolean[];
  /** M1: verdict returned by `gradeRelevance` (when chunks present). Default true. */
  readonly relevant?: boolean;
  /** M1: per-call sequence for `gradeRelevance`. */
  readonly relevanceSequence?: readonly boolean[];
  /** M10 T2.1: verdict returned by `gradeAnswerRelevance` (when answer non-empty). Default true. */
  readonly answerRelevant?: boolean;
  /** M10 T2.1: score returned by `gradeCorrectness` (1–5). Default 5. */
  readonly correctness?: number;
}

/** Build a deterministic stub grader. */
export function createStubGrader(opts: StubGraderOptions = {}): Grader {
  const grounded = opts.grounded ?? true;
  const sequence = opts.sequence;
  const relevant = opts.relevant ?? true;
  const relevanceSequence = opts.relevanceSequence;
  const answerRelevant = opts.answerRelevant ?? true;
  const correctness = opts.correctness ?? 5;
  let groundCall = 0;
  let relCall = 0;
  return {
    gradeGroundedness(_answer: string, chunks: readonly ScoredChunk[]): Promise<boolean> {
      const idx = groundCall;
      groundCall += 1;
      if (chunks.length === 0) return Promise.resolve(false);
      if (sequence !== undefined && idx < sequence.length) {
        return Promise.resolve(sequence[idx]!);
      }
      return Promise.resolve(grounded);
    },
    gradeRelevance(_question: string, chunks: readonly ScoredChunk[]): Promise<boolean> {
      const idx = relCall;
      relCall += 1;
      if (chunks.length === 0) return Promise.resolve(false);
      if (relevanceSequence !== undefined && idx < relevanceSequence.length) {
        return Promise.resolve(relevanceSequence[idx]!);
      }
      return Promise.resolve(relevant);
    },
    gradeAnswerRelevance(_question: string, answer: string): Promise<boolean> {
      // Espelha a economia do grader real: resposta vazia não é relevante, sem consultar
      // o valor configurado. Um stub que divergisse aqui esconderia o comportamento real.
      if (answer.trim() === '') return Promise.resolve(false);
      return Promise.resolve(answerRelevant);
    },
    gradeCorrectness(): Promise<number> {
      return Promise.resolve(correctness);
    },
  };
}
