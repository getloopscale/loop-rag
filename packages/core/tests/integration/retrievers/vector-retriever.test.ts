import { describe, expect, it, vi } from 'vitest';
import type { Pool, QueryResult } from 'pg';

import { createVectorRetriever, EMBEDDINGS_DIM } from '../../../src/domain/retrievers/vector-retriever.js';
import { RetrieverError } from '../../../src/domain/retrievers/types.js';
import { RetrieveParamsSchema } from '../../../src/contract/retrieval/retrieve-params.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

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

  it('T2.2 rerank_undefined_does_not_throw', async () => {
    // R1.4.x T2.2 (ADR D4): schema default = false; explicit undefined
    // (post-Zod) is falsy and must NOT trigger the NOT IMPLEMENTED guard.
    // Locked title for scenario #7 of the T4.1 dogfood gate.
    const r = createVectorRetriever({
      pool: fakePool(() => [
        {
          id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
          text: 'hello',
          index: 0,
          metadata: {},
          document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa',
          document_name: 'doc.txt',
          document_metadata: {},
          score: 0.9,
        },
      ]),
      embedder: makeEmbedder(),
    });
    // Parse WITHOUT rerank field — schema default kicks in (rerank=false).
    const params = RetrieveParamsSchema.parse({ query: 'x' });
    await expect(r.retrieve(params)).resolves.toBeDefined();
    recordScenarioPass(SCENARIO_TITLES.T2_2_rerank_undefined_does_not_throw);
  });

  it('vector_retriever_rerank_truthy_but_not_true_still_throws (EC-5)', async () => {
    // R1.4.x T2.2 (ADR D4 EC-5): a caller bypassing Zod with `rerank: 1`
    // (truthy non-bool) MUST still trip the guard. Boolean(1) === true.
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    // Construct params manually (bypass Zod) to inject truthy non-bool.
    const params = {
      ...RetrieveParamsSchema.parse({ query: 'x' }),
      rerank: 1 as unknown as boolean,
    };
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('vector_retriever_max_chunks_per_document_concrete_value_throws (EC-5)', async () => {
    // R1.4.x T2.2 (EC-5): a concrete value (Zod-validated `number`) trips
    // the NOT IMPLEMENTED guard.
    const r = createVectorRetriever({
      pool: fakePool(() => []),
      embedder: makeEmbedder(),
    });
    const params = {
      ...RetrieveParamsSchema.parse({ query: 'x' }),
      max_chunks_per_document: 5 as unknown as number,
    };
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('vector_retriever_max_chunks_per_document_null_does_not_throw (EC-5)', async () => {
    // R1.4.x T2.2 (EC-5) — semantic resolution: `null` and `undefined` are
    // both treated as "not provided" via `!= null` (Zod-style omit). This is
    // the principled fix the plan's Deep Dive code chose (the plan's RED
    // bullet had an inverted assertion that contradicted its own Deep Dive
    // code; we honor the Deep Dive — null is opt-out, not opt-in).
    const r = createVectorRetriever({
      pool: fakePool(() => [
        {
          id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
          text: 'hello',
          index: 0,
          metadata: {},
          document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa',
          document_name: 'doc.txt',
          document_metadata: {},
          score: 0.9,
        },
      ]),
      embedder: makeEmbedder(),
    });
    const paramsWithNull = {
      ...RetrieveParamsSchema.parse({ query: 'x' }),
      max_chunks_per_document: null as unknown as number | undefined,
    };
    await expect(r.retrieve(paramsWithNull)).resolves.toBeDefined();
  });

  it('vector_retriever_max_chunks_per_document_undefined_does_not_throw (EC-5)', async () => {
    // Explicit undefined (post-Zod default) — must NOT trigger the guard.
    const r = createVectorRetriever({
      pool: fakePool(() => [
        {
          id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
          text: 'hello',
          index: 0,
          metadata: {},
          document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa',
          document_name: 'doc.txt',
          document_metadata: {},
          score: 0.9,
        },
      ]),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x' }); // max_chunks_per_document omitted
    expect(params.max_chunks_per_document).toBeUndefined();
    await expect(r.retrieve(params)).resolves.toBeDefined();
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
