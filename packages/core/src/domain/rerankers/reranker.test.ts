/**
 * R2.2 — reranker contract + stub tests.
 *
 * Local cross-encoder tests are deferred to integration (requires model
 * download). Stub tests validate the interface contract.
 */
import { describe, expect, it } from 'vitest';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import { createStubReranker } from './stub-reranker.js';
import type { Reranker } from './types.js';
import { RerankerError } from './types.js';

function makeChunk(id: string, score: number, text = `text-${id}`): ScoredChunk {
  return {
    id,
    text,
    score,
    index: 0,
    metadata: {},
    document_id: 'doc_1',
    document_name: 'test',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

describe('Reranker interface contract (R2.2)', () => {
  it('Reranker has provider and model fields', () => {
    const r: Reranker = createStubReranker();
    expect(r.provider).toBe('stub');
    expect(r.model).toBe('stub');
  });

  it('RerankerError has correct name', () => {
    const err = new RerankerError('test', undefined, { key: 'val' });
    expect(err.name).toBe('RerankerError');
    expect(err.context).toEqual({ key: 'val' });
  });
});

describe('createStubReranker (R2.2)', () => {
  it('returns chunks in original order with rerank_score = score', async () => {
    const r = createStubReranker();
    const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.5)];
    const result = await r.rerank('query', chunks);
    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe('a');
    expect(result[0]!.rerank_score).toBe(0.9);
    expect(result[1]!.rerank_score).toBe(0.5);
  });

  it('returns empty array for empty input', async () => {
    const r = createStubReranker();
    const result = await r.rerank('query', []);
    expect(result).toHaveLength(0);
  });

  it('respects top_n truncation', async () => {
    const r = createStubReranker();
    const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.7), makeChunk('c', 0.5)];
    const result = await r.rerank('query', chunks, { top_n: 2 });
    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe('a');
    expect(result[1]!.id).toBe('b');
  });

  it('dispose is a no-op', () => {
    const r = createStubReranker();
    expect(() => r.dispose?.()).not.toThrow();
  });
});
