/**
 * R4.1.5 T5.1 — integration test for POST /v1/answers against real
 * pgvector + deterministic stub LlmProvider. THIS IS THE GOAL SMART
 * METRIC.
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2
 * (SHA 5eb54183b03328adfff0c43596c8460796f36d516fe8afbb12b6146aebd0226c)
 *
 * Goal: pre-seed 5 deterministic chunks via pipeline.ingest; inject
 * stub LlmProvider that captures messages + echoes the FIRST [shortId]
 * marker found in the LAST user message (lib's format per R1.5 ADR D3);
 * POST /v1/answers; assert body.answer non-empty + body.citations.length
 * >= 1 + body.citations[0].chunk_id === body.retrieved_chunks[0].id.
 *
 * EC-1 ABSORPTION (silent-flakiness guard): BEFORE asserting on
 * citations, the test inspects the captured messages and asserts the
 * lib's `buildMessages` actually embedded `[shortId]` markers in the
 * LAST user message. Without this guard, a future lib refactor that
 * changes the prompt format (e.g., to system message or different
 * marker shape) would silently break the citation contract — the test
 * would still PASS with body.citations === [] because the stub never
 * finds a marker. The pin makes the failure LOUD at the right layer.
 *
 * EC-7-style: Promise.all(3) concurrent answers on same collection
 * exercise shared state.
 *
 * Gated by LOOPRAG_PG_URI (describeIntegration skips otherwise).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import type { LlmProvider, Message } from 'looprag-core/llm-providers';
import { createVectorRetriever } from 'looprag-core/retrievers';

import { createTestApp as createApp } from './_helpers/auth.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { seedRetrievalCorpus, type SeededCorpus } from './_helpers/seed-corpus.js';

interface AnswerResponse {
  id: string;
  status: 'completed' | 'pending' | 'in_progress' | 'failed';
  answer: string | null;
  citations: { chunk_id: string; document_id: string }[];
  retrieved_chunks?: { id: string; text: string }[];
  trace_id: string;
}

/**
 * Stub LlmProvider that:
 *   1. Captures every messages array passed to generate() — for EC-1
 *      pin inspection.
 *   2. Parses the FIRST `[shortId]` marker out of the LAST user
 *      message (lib's R1.5 ADR D3 format: `[a-z0-9_]{7,8}`).
 *   3. Echoes it back in the response so lib's `extractCitations`
 *      finds it.
 */
const MARKER_RE = /\[([a-z0-9_]{7,8})\]/i;

function makeMarkerEchoStubLlm(): { provider: LlmProvider; captured: Message[][] } {
  const captured: Message[][] = [];
  const provider: LlmProvider = {
    async generate(messages: Message[]) {
      captured.push(messages);
      const lastUser = messages[messages.length - 1]?.content ?? '';
      const match = MARKER_RE.exec(lastUser);
      const marker = match !== null ? match[0] : '[unknown]';
      return {
        text: `Based on the context, the answer references ${marker}.`,
        finishReason: 'stop',
      };
    },
  };
  return { provider, captured };
}

describeIntegration('POST /v1/answers against real pgvector (R4.1.5 T5.1 — Goal gate)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('THE Goal gate — 5 chunks seeded, citations[0].chunk_id === retrieved_chunks[0].id', async () => {
    const pool = await getPool();
    const corpus: SeededCorpus = await seedRetrievalCorpus(pool);

    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const { provider: llmProvider, captured } = makeMarkerEchoStubLlm();
    const app = createApp({ pool, embedder, retriever, llmProvider });

    const seededQuestion = corpus.texts[0];
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: seededQuestion,
        collection_id: corpus.collection_id,
        top_k: 5,
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnswerResponse;

    // EC-1 PIN (silent-flakiness guard, MANDATORY per plan v1.1+):
    // BEFORE asserting on citations, verify the lib's buildMessages
    // actually embedded [shortId] markers in the LAST user message.
    // If this fails, the lib's prompt format changed and the citation
    // assertions below would silently mis-test — re-pin lib's format
    // first, then re-evaluate this test.
    expect(captured.length).toBeGreaterThan(0);
    const lastMessages = captured[captured.length - 1]!;
    const lastUserContent = lastMessages[lastMessages.length - 1]?.content ?? '';
    expect(lastUserContent).toMatch(MARKER_RE);

    // Goal SMART contract:
    expect(body.id).toMatch(/^ans_/);
    expect(body.trace_id).toMatch(/^trc_/);
    expect(body.status).toBe('completed');
    expect(body.answer).toBeTruthy();
    expect(body.answer?.length ?? 0).toBeGreaterThan(0);
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.retrieved_chunks?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(body.citations[0]?.chunk_id).toBe(body.retrieved_chunks?.[0]?.id);
  });

  it('EC-7 — Promise.all(3) concurrent answers on same collection all return 200 + same shape', async () => {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);

    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const { provider: llmProvider } = makeMarkerEchoStubLlm();
    const app = createApp({ pool, embedder, retriever, llmProvider });

    const body = JSON.stringify({
      question: corpus.texts[2],
      collection_id: corpus.collection_id,
      top_k: 3,
    });

    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        app.request('/v1/answers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        }),
      ),
    );
    expect(results.length).toBe(3);
    for (const r of results) {
      expect(r.status).toBe(200);
      const parsed = (await r.json()) as AnswerResponse;
      expect(parsed.status).toBe('completed');
      expect(parsed.answer).toBeTruthy();
      expect(parsed.citations.length).toBeGreaterThanOrEqual(1);
    }
  });
}, 30_000);
