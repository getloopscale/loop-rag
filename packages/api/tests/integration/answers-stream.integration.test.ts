/**
 * Integration test — POST /v1/answers/stream against REAL pgvector
 * (r4-api-answers-streaming T1.2). THE Goal gate: the real lib
 * `pipeline.answerStream` (query → generateStream → extractCitations) bridges
 * over SSE end-to-end. App built WITHOUT a pipeline override so
 * `createAnswerPipeline` wires the real streaming path from the injected
 * stub LlmProvider (which implements `generateStream`).
 *
 * Gated by LOOPRAG_PG_URI (describeIntegration skips otherwise).
 */
import { createStubEmbedder } from 'looprag-core/embedders';
import type { LlmProvider, LlmDelta, Message } from 'looprag-core/llm-providers';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { seedRetrievalCorpus, type SeededCorpus } from './_helpers/seed-corpus.js';

const STUB_DIM = 1536;
const MARKER_RE = /\[([a-z0-9_]{7,8})\]/i;

/** Stub LlmProvider whose generateStream echoes the first `[shortId]` marker
 * from the last user message as streamed deltas, so the lib's post-stream
 * `extractCitations` finds ≥1 citation referencing a seeded chunk. */
function makeStreamingStubLlm(): LlmProvider {
  return {
    generate(messages: Message[]) {
      const marker = MARKER_RE.exec(messages[messages.length - 1]?.content ?? '')?.[0] ?? '[unknown]';
      return Promise.resolve({ text: `Answer ${marker}.`, finishReason: 'stop' as const });
    },
     
    async *generateStream(messages: Message[]): AsyncIterable<LlmDelta> {
      const marker = MARKER_RE.exec(messages[messages.length - 1]?.content ?? '')?.[0] ?? '[unknown]';
      yield { text: 'Based on ' };
      yield { text: `the context ${marker} ` };
      yield { text: 'is the answer.' };
    },
  };
}

interface ParsedFrame {
  event?: string;
  data?: string;
}
function parseSSE(body: string): ParsedFrame[] {
  return body
    .split('\n\n')
    .filter((b) => b.trim() !== '')
    .map((block) => {
      const frame: ParsedFrame = {};
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) frame.event = line.slice(6).trim();
        else if (line.startsWith('data:')) frame.data = line.slice(5).trim();
      }
      return frame;
    });
}

describeIntegration('POST /v1/answers-stream against real pgvector (T1.2 — Goal gate)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_real_answerstream_emits_sse_sequence', async () => {
    const pool = await getPool();
    const corpus: SeededCorpus = await seedRetrievalCorpus(pool);
    const app = createApp({
      pool,
      embedder: createStubEmbedder({ dimensions: STUB_DIM }),
      llmProvider: makeStreamingStubLlm(),
    });

    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 5 }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const frames = parseSSE(await res.text());
    const events = frames.map((f) => f.event);
    // ≥1 delta, exactly 1 citations, exactly 1 done — in order
    expect(events.filter((e) => e === 'delta').length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => e === 'citations')).toHaveLength(1);
    expect(events.filter((e) => e === 'done')).toHaveLength(1);
    const citationsIdx = events.indexOf('citations');
    const doneIdx = events.indexOf('done');
    expect(events.lastIndexOf('delta')).toBeLessThan(citationsIdx);
    expect(citationsIdx).toBeLessThan(doneIdx);
  });

  it('test_real_stream_citations_reference_seeded_chunks', async () => {
    const pool = await getPool();
    const corpus: SeededCorpus = await seedRetrievalCorpus(pool);
    const app = createApp({
      pool,
      embedder: createStubEmbedder({ dimensions: STUB_DIM }),
      llmProvider: makeStreamingStubLlm(),
    });

    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 5 }),
    });

    const frames = parseSSE(await res.text());
    const citationsFrame = frames.find((f) => f.event === 'citations');
    expect(citationsFrame?.data).toBeDefined();
    const payload = JSON.parse(citationsFrame!.data!) as {
      retrieved_chunks: { id: string; document_id: string }[];
    };
    // the real retrieval ran against pgvector — retrieved_chunks come from the seeded corpus
    expect(payload.retrieved_chunks.length).toBeGreaterThanOrEqual(1);
    expect(corpus.doc_ids).toContain(payload.retrieved_chunks[0]!.document_id);
  });
}, 30_000);
