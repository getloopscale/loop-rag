/**
 * ROADMAP-v7 M1/M2 — a `Retriever` that AUTO-SELECTS its sub-retriever by classifying the query and mapping
 * the class through the SHARED `routerPolicy` (the same policy the production router uses — ADR-M2-2, DRY):
 * global_sensemaking → global, multi_hop → graph, local_fact → hybrid. Used by the M1/M2 baseline harness to
 * measure the ROUTER-auto-selected per-stratum recall via the shipped `runEvaluation`.
 *
 * Fail-soft (mirrors the production `routeStrategy`): a classifier error degrades to the default (vector)
 * sub-retriever, never a thrown eval case.
 */
import type { ScoredChunk } from '../src/contract/chunk/index.js';
import type { RetrievalStrategy } from '../src/contract/retrieval/index.js';
import type { RetrieveParams } from '../src/contract/retrieval/index.js';
import { routerPolicy } from '../src/domain/query-classifier/index.js';
import type { QueryClass, QueryClassifier } from '../src/domain/query-classifier/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

/** The sub-retrievers the router dispatches to, keyed by the strategy the policy maps a class to. */
export interface RouterSubRetrievers {
  readonly global: Pick<Retriever, 'retrieve'>;
  readonly graph: Pick<Retriever, 'retrieve'>;
  readonly hybrid: Pick<Retriever, 'retrieve'>;
  /** The fail-soft default (classifier error). */
  readonly vector: Pick<Retriever, 'retrieve'>;
}

// v9-M2 T1.1 step 6 (EC-2): THROWAWAY. The 'global' / 'graph' switch arms no longer
// typecheck once those strategies leave RetrievalStrategy. This shape exists ONLY to
// keep this commit green; T1.2 deletes this file and every importer (ADR D7).
function subForStrategy(subs: RouterSubRetrievers, s: RetrievalStrategy): Pick<Retriever, 'retrieve'> {
  switch (s) {
    case 'hybrid':
      return subs.hybrid;
    default:
      return subs.vector; // vector / keyword (policy never maps to keyword today)
  }
}

export function createRouterRetriever(
  classifier: QueryClassifier,
  subs: RouterSubRetrievers,
): Pick<Retriever, 'retrieve'> {
  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      let cls: QueryClass | null = null;
      try {
        cls = await classifier.classify(params.query);
      } catch {
        // Fail-soft: proceed on the default (vector) sub-retriever (mirrors the production fail-closed policy).
      }
      const sub = cls === null ? subs.vector : subForStrategy(subs, routerPolicy(cls));
      return sub.retrieve(params);
    },
  };
}
