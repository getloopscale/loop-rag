/**
 * R4.1.4 T5.1 — integration test for POST /v1/retrievals against
 * real pgvector. THIS IS THE GOAL SMART METRIC.
 *
 * Plan: knowledge-base/plans/r4-api-retrievals-plan.md v1.0
 * Goal: pre-seed 5 deterministic chunks via pipeline.ingest; POST
 * retrieval; assert results.length===5 + results[0].score > 0.7 +
 * text-match.
 *
 * EC-6: query text === one of the seeded chunk texts (identity);
 *       stub embedder produces same vector → cosine = 1.0.
 * EC-7: Promise.all(5) concurrent retrievals exercise shared state.
 * EC-8: chunks.length === 5 assertion inside seed-corpus.ts.
 * EC-9 (accepted): pipeline.ingest is LIB (sync await), NOT worker.
 *
 * Gated by LOOPRAG_PG_URI (describeIntegration skips otherwise).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import { createVectorRetriever } from 'looprag-core/retrievers';

import { createTestApp as createApp } from './_helpers/auth.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { seedRetrievalCorpus, type SeededCorpus } from './_helpers/seed-corpus.js';

interface RetrievalResponse {
  trace_id: string;
  results: { text: string; score: number; document_id: string }[];
}

describeIntegration('POST /v1/retrievals against real pgvector (R4.1.4 T5.1 — Goal gate)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('THE Goal gate — 5 chunks seeded, identical-text query returns top-5 with score > 0.7', async () => {
    const pool = await getPool();
    const corpus: SeededCorpus = await seedRetrievalCorpus(pool);

    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const app = createApp({ pool, embedder, retriever });

    const seededQuery = corpus.texts[0];
    const res = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: seededQuery,
        strategy: 'vector',
        top_k: 5,
        collection_id: corpus.collection_id,
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RetrievalResponse;
    expect(body.trace_id).toMatch(/^trc_[a-z0-9]+$/);
    expect(body.results.length).toBe(5);
    // EC-6: identical text ⇒ stub cosine = 1.0; vector retriever maps
    // cosine distance 0 → similarity score 1.0. Hard floor > 0.7
    // guarantees the Goal gate.
    expect(body.results[0]?.score).toBeGreaterThan(0.7);
    // text-match: top-1 must contain at least one keyword from the seed
    const topText = body.results[0]?.text ?? '';
    expect(topText).toBe(seededQuery);
  });

  it('EC-7 — Promise.all(5) concurrent retrievals on same collection all return 200 + same shape', async () => {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);

    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const app = createApp({ pool, embedder, retriever });

    const body = JSON.stringify({
      query: corpus.texts[2],
      strategy: 'vector',
      top_k: 3,
      collection_id: corpus.collection_id,
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request('/v1/retrievals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        }),
      ),
    );
    expect(results.length).toBe(5);
    for (const r of results) {
      expect(r.status).toBe(200);
      const parsed = (await r.json()) as RetrievalResponse;
      expect(parsed.results.length).toBe(3);
    }
  });
}, 30_000);
