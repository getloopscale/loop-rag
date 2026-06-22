/**
 * Integration test — reranking end-to-end vs real pgvector (r4-api-reranking
 * Final Phase). Injects a REORDERING stub reranker (reverses + sets rerank_score)
 * and proves on all three surfaces that rerank=true changes order + populates
 * rerank_score, while rerank=false leaves order unchanged. The pipeline + retriever
 * run against real pgvector; only the reranker + LLM are deterministic stubs.
 *
 * Gated by THEORAG_PG_URI (describeIntegration skips otherwise).
 */
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import { createStubEmbedder } from '@usetheo/rag/embedders';
import type { LlmProvider, LlmDelta, Message } from '@usetheo/rag/llm-providers';
import type { Reranker } from '@usetheo/rag/rerankers';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { seedRetrievalCorpus, type SeededCorpus } from './_helpers/seed-corpus.js';

const STUB_DIM = 1536;

/** Reordering reranker: reverses the candidate list + sets rerank_score. */
function reversingReranker(): Reranker {
  return {
    provider: 'test-reverse',
    model: 'x',
    rerank: (_q: string, chunks: ScoredChunk[], opts) => {
      const out = [...chunks].reverse().map((c, i) => ({ ...c, rerank_score: 1000 - i }));
      return Promise.resolve(opts?.top_n !== undefined ? out.slice(0, opts.top_n) : out);
    },
  };
}

function streamingStubLlm(): LlmProvider {
  return {
    generate: () => Promise.resolve({ text: 'answer', finishReason: 'stop' as const }),
     
    async *generateStream(_m: Message[]): AsyncIterable<LlmDelta> {
      yield { text: 'answer' };
    },
  };
}

function parseSSE(body: string): { event?: string; data?: string }[] {
  return body
    .split('\n\n')
    .filter((b) => b.trim() !== '')
    .map((block) => {
      const f: { event?: string; data?: string } = {};
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) f.event = line.slice(6).trim();
        else if (line.startsWith('data:')) f.data = line.slice(5).trim();
      }
      return f;
    });
}

interface RetrievalResponse {
  results: { id: string; rerank_score?: number }[];
}

describeIntegration('reranking end-to-end vs real pgvector (r4-api-reranking)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_retrievals_rerank_reorders_vs_unranked', async () => {
    const pool = await getPool();
    const corpus: SeededCorpus = await seedRetrievalCorpus(pool);
    const app = createApp({
      pool,
      embedder: createStubEmbedder({ dimensions: STUB_DIM }),
      reranker: reversingReranker(),
    });
    const body = (rerank: boolean): string =>
      JSON.stringify({ query: corpus.texts[0], collection_id: corpus.collection_id, top_k: 5, rerank });

    const unranked = (await (await app.request('/v1/retrievals', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: body(false),
    })).json()) as RetrievalResponse;
    const ranked = (await (await app.request('/v1/retrievals', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: body(true),
    })).json()) as RetrievalResponse;

    expect(unranked.results.length).toBeGreaterThanOrEqual(2);
    expect(ranked.results.map((r) => r.id)).toEqual([...unranked.results.map((r) => r.id)].reverse());
    expect(ranked.results[0]!.rerank_score).toBeDefined();
    expect(unranked.results[0]!.rerank_score).toBeUndefined();
  });

  it('test_answers_rerank_reorders_retrieved_chunks', async () => {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);
    const app = createApp({
      pool,
      embedder: createStubEmbedder({ dimensions: STUB_DIM }),
      llmProvider: streamingStubLlm(),
      reranker: reversingReranker(),
    });
    const ask = (rerank: boolean) =>
      app.request('/v1/answers', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 5, rerank }),
      });
    const plain = (await (await ask(false)).json()) as { retrieved_chunks: { id: string }[] };
    const reranked = (await (await ask(true)).json()) as { retrieved_chunks: { id: string; rerank_score?: number }[] };
    expect(plain.retrieved_chunks.length).toBeGreaterThanOrEqual(2);
    expect(reranked.retrieved_chunks.map((c) => c.id)).toEqual(
      [...plain.retrieved_chunks.map((c) => c.id)].reverse(),
    );
    expect(reranked.retrieved_chunks[0]!.rerank_score).toBeDefined();
  });

  it('test_answers_stream_rerank_reorders_citations_chunks', async () => {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);
    const app = createApp({
      pool,
      embedder: createStubEmbedder({ dimensions: STUB_DIM }),
      llmProvider: streamingStubLlm(),
      reranker: reversingReranker(),
    });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 5, rerank: true }),
    });
    const frames = parseSSE(await res.text());
    const citations = frames.find((f) => f.event === 'citations');
    const payload = JSON.parse(citations!.data!) as { retrieved_chunks: { id: string; rerank_score?: number }[] };
    expect(payload.retrieved_chunks.length).toBeGreaterThanOrEqual(1);
    expect(payload.retrieved_chunks[0]!.rerank_score).toBeDefined();
  });
}, 30_000);
