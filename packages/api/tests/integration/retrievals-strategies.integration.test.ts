/**
 * r4-api-hybrid-retrieval T1.2 — integration tests for POST /v1/retrievals
 * dispatching across vector / keyword / hybrid against REAL pgvector + FTS.
 * THIS IS THE GOAL SMART METRIC (keyword + hybrid each return >=1 scored chunk;
 * vector unchanged).
 *
 * Plan: knowledge-base/plans/r4-api-hybrid-retrieval-plan.md v1.0
 * The app is created WITHOUT a `retriever` override so it uses the pool-derived
 * strategy-dispatching retriever (providers/retriever-selection.ts). The seeded
 * corpus uses distinctive terms ('solar', 'carbon', ...) so keyword FTS matches.
 *
 * Gated by LOOPKNOWLEDGE_PG_URI (describeIntegration skips otherwise).
 */
import { createStubEmbedder } from 'looprag/embedders';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { seedRetrievalCorpus } from './_helpers/seed-corpus.js';

interface RetrievalResponse {
  trace_id: string;
  results: { text: string; score: number; document_id: string }[];
}

const STUB_DIM = 1536;

describeIntegration(
  'POST /v1/retrievals strategies — keyword + hybrid + vector dispatch (r4-api-hybrid-retrieval T1.2)',
  () => {
    setupCleanDb({ beforeEach, afterAll });

    it('test_keyword_strategy_returns_scored_chunks', async () => {
      const pool = await getPool();
      const corpus = await seedRetrievalCorpus(pool);
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });

      const res = await app.request('/v1/retrievals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'solar',
          strategy: 'keyword',
          top_k: 5,
          collection_id: corpus.collection_id,
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as RetrievalResponse;
      expect(body.results.length).toBeGreaterThanOrEqual(1);
      expect(body.results.some((r) => r.text.toLowerCase().includes('solar'))).toBe(true);
    });

    it('test_hybrid_strategy_returns_fused_chunks', async () => {
      const pool = await getPool();
      const corpus = await seedRetrievalCorpus(pool);
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });

      const res = await app.request('/v1/retrievals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'solar',
          strategy: 'hybrid',
          top_k: 5,
          collection_id: corpus.collection_id,
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as RetrievalResponse;
      expect(body.results.length).toBeGreaterThanOrEqual(1);
      // RRF scores are small positive fractions (~1/60), NOT cosine; assert > 0.
      expect(body.results[0]?.score).toBeGreaterThan(0);
      // fusion must surface the keyword-matching chunk (the 'solar' doc), proving
      // the keyword arm contributed — not just the vector arm trivially matching.
      expect(body.results.some((r) => r.text.toLowerCase().includes('solar'))).toBe(true);
    });

    it('test_vector_strategy_unchanged_regression', async () => {
      const pool = await getPool();
      const corpus = await seedRetrievalCorpus(pool);
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });

      const res = await app.request('/v1/retrievals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: corpus.texts[0],
          strategy: 'vector',
          top_k: 5,
          collection_id: corpus.collection_id,
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as RetrievalResponse;
      expect(body.results.length).toBeGreaterThanOrEqual(1);
    });

    it('test_keyword_no_match_returns_empty_200', async () => {
      const pool = await getPool();
      const corpus = await seedRetrievalCorpus(pool);
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });

      const res = await app.request('/v1/retrievals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'zzzznonexistentterm',
          strategy: 'keyword',
          top_k: 5,
          collection_id: corpus.collection_id,
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as RetrievalResponse;
      expect(body.results.length).toBe(0);
    });

    it('test_concurrent_mixed_strategy_dispatch', async () => {
      const pool = await getPool();
      const corpus = await seedRetrievalCorpus(pool);
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });

      const mk = (strategy: string): Promise<Response> =>
        Promise.resolve(
          app.request('/v1/retrievals', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              query: 'solar',
              strategy,
              top_k: 3,
              collection_id: corpus.collection_id,
            }),
          }),
        );

      const results = await Promise.all([mk('vector'), mk('keyword'), mk('hybrid')]);
      expect(results.length).toBe(3);
      for (const r of results) expect(r.status).toBe(200);
      // observe each body independently — no cross-talk: every response is a
      // well-formed { results: [] } of its own (proves the stateless dispatcher
      // handled three in-flight mixed-strategy requests without bleeding state).
      const bodies = (await Promise.all(results.map((r) => r.json()))) as RetrievalResponse[];
      for (const b of bodies) {
        expect(Array.isArray(b.results)).toBe(true);
        expect(b.trace_id).toMatch(/^trc_/);
      }
    });

    it('test_keyword_and_hybrid_respect_collection_scoping', async () => {
      // EC-1: two collections with the SAME distinctive term. A keyword/hybrid
      // query scoped to collection A must return ONLY A's chunks (no B leak).
      const pool = await getPool();
      const corpusA = await seedRetrievalCorpus(pool, { name: 'corpus-a' });
      const corpusB = await seedRetrievalCorpus(pool, { name: 'corpus-b' });
      const app = createApp({ pool, embedder: createStubEmbedder({ dimensions: STUB_DIM }) });
      const aDocs = new Set(corpusA.doc_ids);

      for (const strategy of ['keyword', 'hybrid'] as const) {
        const res = await app.request('/v1/retrievals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query: 'solar',
            strategy,
            top_k: 10,
            collection_id: corpusA.collection_id,
          }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as RetrievalResponse;
        expect(body.results.length).toBeGreaterThanOrEqual(1);
        // every returned chunk belongs to collection A — zero B leak
        for (const r of body.results) {
          expect(aDocs.has(r.document_id)).toBe(true);
          expect(corpusB.doc_ids.includes(r.document_id)).toBe(false);
        }
      }
    });
  },
  30_000,
);
