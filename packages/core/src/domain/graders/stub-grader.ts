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
  /** When set, the Nth call returns this verdict instead of `grounded`
   * (lets a test model "ungrounded then grounded after regen"). */
  readonly sequence?: readonly boolean[];
}

/** Build a deterministic stub grader. */
export function createStubGrader(opts: StubGraderOptions = {}): Grader {
  const grounded = opts.grounded ?? true;
  const sequence = opts.sequence;
  let call = 0;
  return {
    gradeGroundedness(_answer: string, chunks: readonly ScoredChunk[]): Promise<boolean> {
      const idx = call;
      call += 1;
      if (chunks.length === 0) return Promise.resolve(false);
      if (sequence !== undefined && idx < sequence.length) {
        return Promise.resolve(sequence[idx]!);
      }
      return Promise.resolve(grounded);
    },
  };
}
