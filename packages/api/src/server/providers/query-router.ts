/**
 * ROADMAP-v7 M0 — the query-router intercept, shared by the `/v1/answers` and
 * `/v1/retrievals` handlers (DRY). Given a classifier (or `undefined` when the router
 * is off), whether the CALLER omitted `strategy`, and the query, it decides the effective
 * strategy + the observability metadata.
 *
 * Invariants (ADR-M0-2/M0-3, extended by ADR-M2-2):
 *   - Explicit strategy always wins: if the caller passed `strategy`, the router is a no-op.
 *   - The class → strategy mapping is the SHARED `routerPolicy` (M2): global_sensemaking→global,
 *     multi_hop→graph, local_fact→hybrid — the same policy the eval router-retriever uses (DRY).
 *     graph/global already fail-close to vector, so a routed pick is never a dead end.
 *   - Fail-soft: a classifier error never throws to the caller — the request proceeds on the
 *     default strategy and the decision is marked `fallback: true` (a VISIBLE, metered fallback).
 */
import type { RetrievalStrategy } from '@usetheo/rag/contract/retrieval';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';
import { routerPolicy } from '@usetheo/rag/query-classifier';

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
    // M2: the shared policy maps EVERY class to its best strategy (global/graph/hybrid), not just global.
    return { routerClass, strategy: routerPolicy(routerClass) };
  } catch {
    // Fail-soft: never break the request on a classifier failure (ADR-M0-3). Proceed on the default.
    return { fallback: true };
  }
}
