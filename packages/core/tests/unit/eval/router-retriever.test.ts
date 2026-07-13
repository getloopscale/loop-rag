/**
 * ROADMAP-v7 M1 (T1.1, unit) — the router retriever dispatches by the classified query class:
 * global_sensemaking → the global sub-retriever; every other class → the default vector sub-retriever
 * (M0's policy). A classifier error fails soft to the default.
 */
import { RetrieveParamsSchema } from '../../../src/contract/retrieval/index.js';
import type { QueryClass, QueryClassifier } from '../../../src/domain/query-classifier/index.js';
import type { Retriever } from '../../../src/domain/retrievers/index.js';
import { describe, expect, it } from 'vitest';

import { createRouterRetriever } from '../../../eval/router-retriever.js';

function fixedClassifier(cls: QueryClass): QueryClassifier {
  return { classify: () => Promise.resolve(cls) };
}
function throwingClassifier(): QueryClassifier {
  return { classify: () => Promise.reject(new Error('boom')) };
}
/** A sub-retriever that flips a flag when called. */
function capturing(): { retriever: Pick<Retriever, 'retrieve'>; called: () => boolean } {
  let hit = false;
  return {
    retriever: {
      retrieve: () => {
        hit = true;
        return Promise.resolve([]);
      },
    },
    called: () => hit,
  };
}

const PARAMS = RetrieveParamsSchema.parse({ query: 'q', top_k: 5 });

describe('createRouterRetriever (ROADMAP-v7 M1)', () => {
  it('test_router_retriever_dispatches_global_for_global_query', async () => {
    const g = capturing();
    const v = capturing();
    const router = createRouterRetriever(fixedClassifier('global_sensemaking'), { global: g.retriever, vector: v.retriever });
    await router.retrieve(PARAMS);
    expect(g.called()).toBe(true);
    expect(v.called()).toBe(false);
  });

  it('test_router_retriever_dispatches_vector_for_non_global', async () => {
    for (const cls of ['local_fact', 'multi_hop'] as const) {
      const g = capturing();
      const v = capturing();
      const router = createRouterRetriever(fixedClassifier(cls), { global: g.retriever, vector: v.retriever });
      await router.retrieve(PARAMS);
      expect(v.called()).toBe(true);
      expect(g.called()).toBe(false);
    }
  });

  it('test_router_retriever_fails_soft_to_vector_on_classifier_error', async () => {
    const g = capturing();
    const v = capturing();
    const router = createRouterRetriever(throwingClassifier(), { global: g.retriever, vector: v.retriever });
    await router.retrieve(PARAMS); // must not throw
    expect(v.called()).toBe(true); // fell back to the default
    expect(g.called()).toBe(false);
  });
});
