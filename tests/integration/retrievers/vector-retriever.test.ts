import { describe, expect, it, vi } from 'vitest';
import type { Pool, QueryResult } from 'pg';

import { createVectorRetriever, EMBEDDINGS_DIM } from '../../../src/retrievers/vector-retriever.js';
import { RetrieverError } from '../../../src/retrievers/types.js';
import { RetrieveParamsSchema } from '../../../src/core/retrieval/retrieve-params.js';
import type { Embedder } from '../../../src/embedders/types.js';

/** Stub embedder returning a vector of arbitrary dimension. */
function makeEmbedder(dim = EMBEDDINGS_DIM): Embedder {
  return {
    embed(text) {
      const v = new Array<number>(dim).fill(0);
      // Make it deterministic: seed by string length so the test can assert
      // distinct outputs when needed.
      v[0] = text.length / 100;
      return Promise.resolve(v);
    },
    embedBatch(texts) {
      return Promise.all(texts.map((t) => this.embed(t)));
    },
  };
}

/** Stub `pg.Pool` returning rows from a fixed table. */
type FakePoolHandler = (sql: string, params: unknown[]) => unknown[];

function fakePool(handler: FakePoolHandler): Pool {
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    const rows = handler(sql, params);
    return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } satisfies QueryResult<unknown>;
  });
  return { query } as unknown as Pool;
}

function makeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
    text: 'hello',
    index: 0,
    metadata: {},
    document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa',
    document_name: 'doc.txt',
    document_metadata: {},
    score: 0.95,
    ...overrides,
  };
}

describe('createVectorRetriever — EC absorption (T2.1)', () => {
  it('EC-4: throws RetrieverError when strategy=keyword', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', strategy: 'keyword' });
    try {
      await r.retrieve(params);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      const e = err as RetrieverError;
      expect(e.context?.['strategy']).toBe('keyword');
      expect(e.context?.['defer_to']).toBe('R2.1');
    }
  });

  it('EC-4: throws RetrieverError when strategy=hybrid', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', strategy: 'hybrid' });
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('EC-4: throws on rerank=true (NOT IMPLEMENTED)', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', rerank: true });
    try {
      await r.retrieve(params);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      expect((err as RetrieverError).context?.['feature']).toBe('rerank');
    }
  });

  it('EC-4: throws on max_chunks_per_document set', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({
      query: 'x',
      max_chunks_per_document: 3,
    });
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('EC-4: throws on recency_bias=true', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({
      query: 'x',
      recency_bias: true,
    });
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('EC-3: throws RetrieverError on dimension mismatch', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(384),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x' });
    try {
      await r.retrieve(params);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      const e = err as RetrieverError;
      expect(e.context).toEqual({ expected: EMBEDDINGS_DIM, actual: 384 });
    }
  });

  it('top_k=0 short-circuits and returns empty without hitting the pool', async () => {
    const handler = vi.fn(() => [] as Record<string, unknown>[]);
    const r = createVectorRetriever({
      pool: fakePool(handler),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 0 });
    const out = await r.retrieve(params);
    expect(out).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('happy path: parses pool rows through ScoredChunkSchema', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => [
        makeRow(),
        makeRow({ id: 'chk_bbbbbbbbbbbbbbbbbbbbbbbb', score: 0.7 }),
      ]),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 2 });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(2);
    expect(out[0]?.id).toBe('chk_aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(out[0]?.score).toBe(0.95);
    expect(out[1]?.id).toBe('chk_bbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('EC-6: wraps Zod failure in RetrieverError', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => [
        makeRow({ document_name: null }), // schema requires string
      ]),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 1 });
    try {
      await r.retrieve(params);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      const e = err as RetrieverError;
      expect(e.message).toContain('ScoredChunkSchema');
      expect(e.context?.['row_id']).toBe('chk_aaaaaaaaaaaaaaaaaaaaaaaa');
    }
  });

  it('EC-10: SQL contains tie-breaker ORDER BY ..., c.id ASC', async () => {
    let capturedSql = '';
    const r = createVectorRetriever({
      pool: fakePool((sql) => {
        capturedSql = sql;
        return [];
      }),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 3 });
    await r.retrieve(params);
    expect(capturedSql).toContain('e.vector <=> $1::vector ASC, c.id ASC');
  });

  it('SQL is parameterized — query vector is $1 and never inlined', async () => {
    let capturedSql = '';
    let capturedParams: unknown[] = [];
    const r = createVectorRetriever({
      pool: fakePool((sql, params) => {
        capturedSql = sql;
        capturedParams = params;
        return [];
      }),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 5 });
    await r.retrieve(params);
    // $1 should be the encoded vector string; no inline `[0,0,...]` in SQL.
    expect(capturedSql).toContain('$1::vector');
    expect(typeof capturedParams[0]).toBe('string');
    expect(capturedParams[0]).toMatch(/^\[/);
    // Last param is top_k
    expect(capturedParams[capturedParams.length - 1]).toBe(5);
  });

  it('collection scope appends c.collection_id = $N to WHERE', async () => {
    let capturedSql = '';
    let capturedParams: unknown[] = [];
    const r = createVectorRetriever({
      pool: fakePool((sql, params) => {
        capturedSql = sql;
        capturedParams = params;
        return [];
      }),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({
      query: 'x',
      top_k: 5,
      collection: 'col_abc',
    });
    await r.retrieve(params);
    expect(capturedSql).toContain('c.collection_id =');
    expect(capturedParams).toContain('col_abc');
  });

  it('filter composes into the SQL with parameterized fragments (EC-2)', async () => {
    let capturedSql = '';
    let capturedParams: unknown[] = [];
    const r = createVectorRetriever({
      pool: fakePool((sql, params) => {
        capturedSql = sql;
        capturedParams = params;
        return [];
      }),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({
      query: 'x',
      filter: { dept: 'sales' },
    });
    await r.retrieve(params);
    expect(capturedSql).toContain("metadata->>$2::text = $3::text");
    expect(capturedParams).toContain('dept');
    expect(capturedParams).toContain('sales');
  });

  it('returns ScoredChunk shape consistent with R0.1 contract', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => [makeRow()]),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', top_k: 1 });
    const out = await r.retrieve(params);
    expect(out[0]).toMatchObject({
      id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
      text: 'hello',
      score: 0.95,
      index: 0,
      document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa',
      document_name: 'doc.txt',
    });
  });
});
