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
}

/** Build a deterministic stub grader. */
export function createStubGrader(opts: StubGraderOptions = {}): Grader {
  const grounded = opts.grounded ?? true;
  const sequence = opts.sequence;
  const relevant = opts.relevant ?? true;
  const relevanceSequence = opts.relevanceSequence;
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
  };
}
