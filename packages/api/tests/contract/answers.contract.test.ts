/**
 * R4.1.5 T2.1 — contract tests for POST /v1/answers (RED → GREEN via T3.1).
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2
 * (SHA 5eb54183b03328adfff0c43596c8460796f36d516fe8afbb12b6146aebd0226c)
 *
 * 11 tests covering happy path + error paths + EC absorption (mirrors
 * rc.13 retrievals 15-test pattern with the LLM-specific additions):
 *   1.  200 happy path returns Answer{status:'completed', citations, trace_id}
 *   2.  400 empty question
 *   3.  400 whitespace-only question (EC-2-style)
 *   4.  422 invalid_collection_id (empty string)
 *   5.  404 collection_not_found
 *   6.  422 invalid_request — top_k out of range (51)
 *   7.  422 invalid_request — strict-key rejection (extra top-level key)
 *   8.  400 invalid_json (malformed body)
 *   9.  503 llm_unavailable + Retry-After on LlmProviderError
 *   10. 422 answer_failed on PipelineError (client-shaped)
 *   11. citations[0].chunk_id matches retrieved_chunks[0].id (Goal SMART
 *       at contract level — mirrors lib's answerImpl shape proof)
 *
 * Strategy: createApp({collectionsRepository, pipeline}) uses test seams —
 * in-memory collections + stub Pipeline (T2.1 simplification — T4.1
 * properly DI-wires via llmProvider+createAnswerPipeline). All 11 tests
 * START AS RED because handlers/answers.ts is a stub returning 501
 * unconditionally; T3.1 implements the real handler that makes them GREEN.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Pipeline } from 'looprag-core/pipeline';
import type { Answer } from 'looprag-contract/answer';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

function makeStubPipeline(answerOverride?: Partial<Answer>): Pipeline {
  const baseAnswer: Answer = {
    id: 'ans_abcdefghijklmnopqrstuvwx',
    status: 'completed',
    answer: 'Based on the context, the answer is here.',
    citations: [
      {
        document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx',
        chunk_id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx',
      },
    ],
    retrieved_chunks: [
      {
        id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx',
        text: 'Chunk text 0',
        score: 0.95,
        index: 0,
        metadata: {},
        document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx',
        document_name: 'seed-doc.txt',
        document_metadata: {},
        links: {},
        content_type: 'text',
      },
    ],
    trace_id: 'trc_test_trace_id',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...answerOverride,
  };
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(async () => baseAnswer),
    async *answerStream() { yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' }; },
  };
}

function makeThrowingPipeline(err: Error): Pipeline {
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(async () => {
      throw err;
    }),
    async *answerStream() { yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' }; },
  };
}

describe('POST /v1/answers (R4.1.5 T2.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    // dev-mode contract tests run under the 'default' workspace.
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp(overridePipeline?: Pipeline) {
    return createApp({
      collectionsRepository: collectionsRepo,
      pipeline: overridePipeline ?? makeStubPipeline(),
    });
  }

  it('1) 200 happy path returns completed Answer with citations + trace_id', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'What is the answer?',
        collection_id: seedCollectionId,
        top_k: 5,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Answer;
    expect(body.status).toBe('completed');
    expect(body.answer).toBeTruthy();
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.trace_id).toMatch(/^trc_/);
    expect(body.id).toMatch(/^ans_/);
  });

  it('2) 400 empty question', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: '', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_question');
  });

  it('3) 400 whitespace-only question', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: '   \n\t  ',
        collection_id: seedCollectionId,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_question');
  });

  it('4) 422 invalid_collection_id (empty string)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: '' }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_collection_id');
  });

  it('5) 404 collection_not_found', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: 'col_unknown' }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; id: string };
    expect(body.error).toBe('collection_not_found');
    expect(body.id).toBe('col_unknown');
  });

  it('6) 422 invalid_request when top_k > 50', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'Hi',
        collection_id: seedCollectionId,
        top_k: 51,
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; path: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('top_k');
  });

  it('7) 422 invalid_request rejects unknown top-level key (strict)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'Hi',
        collection_id: seedCollectionId,
        unexpected_field: 42,
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_request');
  });

  it('8) 400 invalid_json (malformed body)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not valid json',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_json');
  });

  it('9) 503 llm_unavailable + Retry-After on LlmProviderError', async () => {
    // Import inside test to avoid top-level side-effects in test config.
    const { LlmProviderError } = await import('looprag-core/llm-providers');
    const throwing = makeThrowingPipeline(
      new LlmProviderError('OpenAI rate limit (429)', null, { provider: 'openai' }),
    );
    const app = makeApp(throwing);
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('llm_unavailable');
    expect(body.detail).toContain('rate limit');
  });

  it('10) 422 answer_failed on PipelineError', async () => {
    const { PipelineError } = await import('looprag-core/pipeline');
    const throwing = makeThrowingPipeline(
      new PipelineError('chunker produced zero fragments'),
    );
    const app = makeApp(throwing);
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(422);
    expect(res.headers.get('Retry-After')).toBeNull();
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('answer_failed');
  });

  it('11) citations[0].chunk_id matches retrieved_chunks[0].id (Goal SMART shape)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'Hi',
        collection_id: seedCollectionId,
        top_k: 5,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Answer;
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.retrieved_chunks?.length).toBeGreaterThanOrEqual(1);
    expect(body.citations[0]?.chunk_id).toBe(body.retrieved_chunks?.[0]?.id);
  });

  // /review pass-1 F-tests-1 absorption — 3 contract tests for the error
  // branches that were DEAD CODE before the pass-1 fix-iteration extended
  // lib's answerImpl re-throw allowlist (commit a1b2c3d4... see CHANGELOG)
  // so EmbedderError + RetrieverError now propagate unwrapped to the
  // handler. Tests pin ADR D3 error classification end-to-end at the
  // contract level.

  it('12) F-tests-1 — 503 embedder_unavailable + Retry-After on EmbedderError', async () => {
    const { EmbedderError } = await import('looprag-core/embedders');
    const throwing = makeThrowingPipeline(
      new EmbedderError('OpenAI rate limit (429)', null, { provider: 'openai' }),
    );
    const app = makeApp(throwing);
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('embedder_unavailable');
    expect(body.detail).toContain('rate limit');
  });

  it('13) F-tests-1 — 503 retrieval_infra_error + Retry-After on dim-mismatch RetrieverError', async () => {
    const { RetrieverError } = await import('looprag-core/retrievers');
    const throwing = makeThrowingPipeline(
      new RetrieverError('embedder dimensions do not match schema', null, {
        expected: 1536,
        actual: 512,
      }),
    );
    const app = makeApp(throwing);
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('retrieval_infra_error');
  });

  it('14) F-tests-1 — 422 retrieval_failed on client-shaped RetrieverError', async () => {
    const { RetrieverError } = await import('looprag-core/retrievers');
    const throwing = makeThrowingPipeline(
      new RetrieverError('filter node must be an object'),
    );
    const app = makeApp(throwing);
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(422);
    expect(res.headers.get('Retry-After')).toBeNull();
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('retrieval_failed');
  });
});
