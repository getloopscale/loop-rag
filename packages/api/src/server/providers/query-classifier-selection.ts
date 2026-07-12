/**
 * ROADMAP-v7 M0 — shared QueryClassifier selection helper. Mirrors `grader-selection.ts`
 * at the role level.
 *
 * Selection rule (ADR-M0-1/M0-4):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else, when the router is ENABLED (`LOOPKNOWLEDGE_QUERY_ROUTER` on, read at the
 *      composition root): the heuristic classifier (zero new deps, no I/O). The LLM
 *      classifier upgrade is M2.
 *   3. Else `undefined` → the router intercept is a no-op → answer/retrieval byte-identical.
 *
 * Pure selection, no side-effects.
 */
import { createHeuristicQueryClassifier } from 'looprag/query-classifier';
import type { QueryClassifier } from 'looprag/query-classifier';

export interface SelectQueryClassifierOptions {
  /** Explicit QueryClassifier injection (test seam). Wins over the default. */
  readonly explicit?: QueryClassifier;
  /** Whether the router is enabled (composition root passes `isEnvFlagTrue(LOOPKNOWLEDGE_QUERY_ROUTER)`). */
  readonly enabled?: boolean;
}

export function selectQueryClassifier(opts: SelectQueryClassifierOptions = {}): QueryClassifier | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  if (opts.enabled === true) return createHeuristicQueryClassifier();
  return undefined;
}
