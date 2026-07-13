/**
 * ROADMAP-v7 M1 — a `Retriever` that AUTO-SELECTS its sub-retriever by classifying the query, mirroring
 * the M0 production router policy (global_sensemaking → the global retriever; every other class → the
 * default vector retriever). Used by the M1 baseline harness to measure the ROUTER-auto-selected recall
 * (vs the v6 explicit `strategy:'global'` = 0.37) via the shipped `runEvaluation`.
 *
 * Fail-soft (mirrors M0's `routeStrategy`): a classifier error degrades to the default (vector)
 * sub-retriever, never a thrown eval case.
 */
import type { ScoredChunk } from '../src/contract/chunk/index.js';
import type { RetrieveParams } from '../src/contract/retrieval/index.js';
import type { QueryClass, QueryClassifier } from '../src/domain/query-classifier/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

export interface RouterSubRetrievers {
  /** Where a `global_sensemaking` classification dispatches. */
  readonly global: Pick<Retriever, 'retrieve'>;
  /** The default — every non-global class dispatches here (M0's policy). */
  readonly vector: Pick<Retriever, 'retrieve'>;
}

export function createRouterRetriever(
  classifier: QueryClassifier,
  subs: RouterSubRetrievers,
): Pick<Retriever, 'retrieve'> {
  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      let cls: QueryClass = 'local_fact';
      try {
        cls = await classifier.classify(params.query);
      } catch {
        // Fail-soft: proceed on the default sub-retriever (ADR-M1-3 mirrors M0's fail-closed policy).
      }
      const sub = cls === 'global_sensemaking' ? subs.global : subs.vector;
      return sub.retrieve(params);
    },
  };
}
