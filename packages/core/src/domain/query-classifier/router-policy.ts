/**
 * ROADMAP-v7 M2 — the router POLICY: the single source of truth mapping a query class to the retrieval
 * strategy the router auto-selects. Consumed by BOTH the production router (`routeStrategy`) and the eval
 * router retriever (ADR-M2-2, DRY) so the two never diverge.
 *
 * The mapping reflects each retriever's DESIGN strength:
 *   - global_sensemaking → global   (community reports for corpus-level themes)
 *   - multi_hop          → graph     (entity-linking traversal — v5 M20's GO)
 *   - local_fact         → hybrid    (BM25 + vector for a specific factual lookup)
 * graph + global already fail-close to vector when their store is empty, so a routed pick is never a dead end.
 */
import type { RetrievalStrategy } from '../../contract/retrieval/index.js';

import type { QueryClass } from './types.js';

const POLICY: Readonly<Record<QueryClass, RetrievalStrategy>> = {
  global_sensemaking: 'global',
  multi_hop: 'graph',
  local_fact: 'hybrid',
};

/** Map a query class to the strategy the router auto-selects for it. */
export function routerPolicy(cls: QueryClass): RetrievalStrategy {
  return POLICY[cls];
}
