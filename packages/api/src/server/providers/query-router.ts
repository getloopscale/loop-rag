/**
 * ROADMAP-v7 M0 — the query-router intercept, shared by the `/v1/answers` and
 * `/v1/retrievals` handlers (DRY). Given a classifier (or `undefined` when the router
 * is off), whether the CALLER omitted `strategy`, and the query, it decides the effective
 * strategy + the observability metadata.
 *
 * Invariants (ADR-M0-2/M0-3):
 *   - Explicit strategy always wins: if the caller passed `strategy`, the router is a no-op.
 *   - Only `global_sensemaking` auto-selects `strategy:'global'`; every other class keeps the
 *     caller's default (M0 minimal slice — richer routing is later milestones).
 *   - Fail-soft: a classifier error never throws to the caller — the request proceeds on the
 *     default strategy and the decision is marked `fallback: true` (a VISIBLE, metered fallback).
 */
import type { RetrievalStrategy } from '@usetheo/rag/contract/retrieval';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';

export interface RouterDecision {
  /** The strategy the router chose to OVERRIDE the default with, or `undefined` to leave the default. */
  readonly strategy?: RetrievalStrategy;
  /** The class the classifier assigned (for the `query_router_class` metric). Absent when the router did not run. */
  readonly routerClass?: string;
  /** True when the classifier errored and the request proceeded on the default strategy. */
  readonly fallback?: boolean;
}

/** Empty decision — the router did not run (off, or the caller set an explicit strategy). */
const NO_ROUTING: RouterDecision = {};

export async function routeStrategy(
  classifier: QueryClassifier | undefined,
  callerOmittedStrategy: boolean,
  query: string,
): Promise<RouterDecision> {
  // Router off, or the caller was explicit → no-op (byte-identical to pre-M0 behavior).
  if (classifier === undefined || !callerOmittedStrategy) return NO_ROUTING;
  try {
    const routerClass = await classifier.classify(query);
    return {
      routerClass,
      // Only global_sensemaking overrides the default; the dispatcher already fail-closes global→vector.
      ...(routerClass === 'global_sensemaking' ? { strategy: 'global' as RetrievalStrategy } : {}),
    };
  } catch {
    // Fail-soft: never break the request on a classifier failure (ADR-M0-3). Proceed on the default.
    return { fallback: true };
  }
}
