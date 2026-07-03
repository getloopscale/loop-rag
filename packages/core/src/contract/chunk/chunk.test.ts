import { describe, expect, it } from 'vitest';
import { makeId } from '../_shared/id.js';
import { ChunkSchema } from './chunk.js';
import { ScoredChunkSchema } from './scored-chunk.js';

const baseChunk = (overrides: Record<string, unknown> = {}) => ({
  id: makeId('chk'),
  document_id: makeId('doc'),
  collection: 'docs',
  index: 0,
  text: 'hello world',
  metadata: {},
  token_count: 2,
  page_number: 1,
  section_title: null,
  created_at: new Date().toISOString(),
  ...overrides,
});

describe('ChunkSchema', () => {
  it('id must match chk_ prefix', () => {
    const bad = baseChunk({ id: makeId('doc') });
    expect(ChunkSchema.safeParse(bad).success).toBe(false);
  });
  it('accepts legacy index=-1', () => {
    expect(ChunkSchema.safeParse(baseChunk({ index: -1 })).success).toBe(true);
  });
  it('rejects index < -1', () => {
    expect(ChunkSchema.safeParse(baseChunk({ index: -2 })).success).toBe(false);
  });
});

describe('ScoredChunkSchema (verbatim from the reference shape)', () => {
  it('requires text/score/id/index/document_id/document_name', () => {
    const base = {
      id: makeId('chk'),
      text: 't',
      score: 0.91,
      index: 0,
      document_id: makeId('doc'),
      document_name: 'sample.pdf',
      document_metadata: {},
      links: {},
      content_type: 'text',
    };
    expect(ScoredChunkSchema.safeParse(base).success).toBe(true);
  });

  it('accepts empty links {}', () => {
    const parsed = ScoredChunkSchema.parse({
      id: makeId('chk'),
      text: 't',
      score: 0,
      index: 0,
      document_id: makeId('doc'),
      document_name: 'x',
      document_metadata: {},
    });
    expect(parsed.links).toEqual({});
  });

  it('supports optional rerank_score', () => {
    const parsed = ScoredChunkSchema.parse({
      id: makeId('chk'),
      text: 't',
      score: 0.5,
      rerank_score: 0.95,
      index: 0,
      document_id: makeId('doc'),
      document_name: 'x',
      document_metadata: {},
      links: {},
      content_type: 'text',
    });
    expect(parsed.rerank_score).toBe(0.95);
  });
});
