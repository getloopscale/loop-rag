/**
 * ROADMAP-v7 M1/M2 (unit) — the router retriever dispatches by the SHARED policy (global_sensemaking →
 * global, multi_hop → graph, local_fact → hybrid). A classifier error fails soft to vector.
 */
import { RetrieveParamsSchema } from '../../../src/contract/retrieval/index.js';
import type { QueryClass, QueryClassifier } from '../../../src/domain/query-classifier/index.js';
import type { Retriever } from '../../../src/domain/retrievers/index.js';
import { describe, expect, it } from 'vitest';

import { createRouterRetriever, type RouterSubRetrievers } from '../../../eval/router-retriever.js';

function fixedClassifier(cls: QueryClass): QueryClassifier {
  return { classify: () => Promise.resolve(cls) };
}
function throwingClassifier(): QueryClassifier {
  return { classify: () => Promise.reject(new Error('boom')) };
}
/** A sub-retriever that flips a flag when called. */
function capturing(): { retriever: Pick<Retriever, 'retrieve'>; called: () => boolean } {
  let hit = false;
  return { retriever: { retrieve: () => { hit = true; return Promise.resolve([]); } }, called: () => hit };
}
function subs(): { subs: RouterSubRetrievers; called: (k: keyof RouterSubRetrievers) => boolean } {
  const caps = { global: capturing(), graph: capturing(), hybrid: capturing(), vector: capturing() };
  return {
    subs: { global: caps.global.retriever, graph: caps.graph.retriever, hybrid: caps.hybrid.retriever, vector: caps.vector.retriever },
    called: (k) => caps[k].called(),
  };
}

const PARAMS = RetrieveParamsSchema.parse({ query: 'q', top_k: 5 });

describe('createRouterRetriever (ROADMAP-v7 M1/M2)', () => {
  it('test_router_retriever_routes_by_policy', async () => {
    for (const [cls, key] of [
      ['global_sensemaking', 'global'],
      ['multi_hop', 'graph'],
      ['local_fact', 'hybrid'],
    ] as const) {
      const s = subs();
      await createRouterRetriever(fixedClassifier(cls), s.subs).retrieve(PARAMS);
      expect(s.called(key)).toBe(true);
      // Exactly one sub-retriever was hit.
      for (const other of ['global', 'graph', 'hybrid', 'vector'] as const) {
        if (other !== key) expect(s.called(other)).toBe(false);
      }
    }
  });

  it('test_router_retriever_fails_soft_to_vector_on_classifier_error', async () => {
    const s = subs();
    await createRouterRetriever(throwingClassifier(), s.subs).retrieve(PARAMS); // must not throw
    expect(s.called('vector')).toBe(true);
    expect(s.called('global')).toBe(false);
  });
});
