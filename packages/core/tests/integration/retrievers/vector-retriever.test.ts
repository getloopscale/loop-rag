import { describe, expect, it, vi } from 'vitest';
import type { Pool, QueryResult, QueryResultRow } from 'pg';

import {
  createVectorRetriever,
  EMBEDDINGS_DIM,
  EXACT_SCOPE_MAX_CHUNKS,
} from '../../../src/domain/retrievers/vector-retriever.js';
import { RetrieverError } from '../../../src/domain/retrievers/types.js';
import { RetrieveParamsSchema } from 'looprag-contract/retrieval';
import type { Embedder } from '../../../src/domain/embedders/types.js';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

/** Stub embedder returning a vector of arbitrary dimension. */
function makeEmbedder(dim = EMBEDDINGS_DIM): Embedder {
  return {
    provider: 'stub', model: 'stub',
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
      // The retriever first asks how large the scope is. These tests are about the
      // statement that goes through the index, so the probe answers a scope above the
      // bound of the exact ranking and the handler sees only the retrieval.
      if (sql.includes('AS scope_chunks')) {
        const probe = [{ scope_chunks: String(EXACT_SCOPE_MAX_CHUNKS + 1) }];
        return { rows: probe, rowCount: 1, command: 'SELECT', oid: 0, fields: [] } satisfies QueryResult<QueryResultRow>;
      }
      // `satisfies QueryResult<QueryResultRow>` requires typed rows; the fake's handler
      // returns `unknown[]`. The cast belongs to the test DOUBLE, not to production (#139).
      const rows = handler(sql, params) as QueryResultRow[];
    return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } satisfies QueryResult<QueryResultRow>;
  });
  // The index is read in a transaction that sets how far it looks. Only the retrieval reaches the handler.
  const client = {
    query: (sql: string, params: unknown[] = []) =>
      sql.includes('passage_vectors') ? query(sql, params) : Promise.resolve({ rows: [] }),
    release: () => undefined,
  };
  return { query, connect: () => Promise.resolve(client) } as unknown as Pool;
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

  it('test_retriever_caps_chunks_per_document_when_set (M10 T1.2)', async () => {
    // d1 contributes 2 chunks (0.9, 0.8), d2 one (0.7); cap=1 → each doc once.
    const r = createVectorRetriever({
      pool: fakePool(() => [
        { id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa', text: 'a', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9 },
        { id: 'chk_bbbbbbbbbbbbbbbbbbbbbbbb', text: 'b', index: 1, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.8 },
        { id: 'chk_cccccccccccccccccccccccc', text: 'c', index: 0, metadata: {}, document_id: 'doc_2aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd2', document_metadata: {}, score: 0.7 },
      ]),
      embedder: makeEmbedder(),
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', max_chunks_per_document: 1 });
    const out = await r.retrieve(params);
    expect(out.map((c) => c.id)).toEqual(['chk_aaaaaaaaaaaaaaaaaaaaaaaa', 'chk_cccccccccccccccccccccccc']);
  });

  it('test_recency_true_reorders_toward_recent (M10 T2.3)', async () => {
    const NOW = Date.parse('2026-07-03T00:00:00.000Z');
    const HOUR = 3_600_000;
    // old: high similarity but 10 days old; new: lower similarity, just ingested.
    const r = createVectorRetriever({
      pool: fakePool(() => [
        { id: 'chk_oldoldoldoldoldoldoldold', text: 'old', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9, created_at: new Date(NOW - 240 * HOUR) },
        { id: 'chk_newnewnewnewnewnewnewnew', text: 'new', index: 0, metadata: {}, document_id: 'doc_2aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd2', document_metadata: {}, score: 0.5, created_at: new Date(NOW) },
      ]),
      embedder: makeEmbedder(),
      now: () => NOW,
      recencyDecay: 1 - 1e-6, // strong recency
    });
    const params = RetrieveParamsSchema.parse({ query: 'x', recency_bias: true });
    const out = await r.retrieve(params);
    expect(out[0]!.id).toBe('chk_newnewnewnewnewnewnewnew');
  });

  it('test_recency_false_is_byte_identical_to_baseline (M10 T2.3)', async () => {
    const rows = () => [
      { id: 'chk_oldoldoldoldoldoldoldold', text: 'old', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9, created_at: new Date('2020-01-01T00:00:00Z') },
      { id: 'chk_newnewnewnewnewnewnewnew', text: 'new', index: 0, metadata: {}, document_id: 'doc_2aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd2', document_metadata: {}, score: 0.5, created_at: new Date('2026-07-03T00:00:00Z') },
    ];
    const r = createVectorRetriever({ pool: fakePool(rows), embedder: makeEmbedder() });
    const out = await r.retrieve(RetrieveParamsSchema.parse({ query: 'x' })); // recency off (default)
    // SQL order preserved (old first by similarity); scores untouched.
    expect(out.map((c) => c.id)).toEqual(['chk_oldoldoldoldoldoldoldold', 'chk_newnewnewnewnewnewnewnew']);
    expect(out[0]!.score).toBe(0.9);
  });

  it('test_chunk_carries_content_type_default_text (M10 T3.1)', async () => {
    const r = createVectorRetriever({
      pool: fakePool(() => [
        { id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa', text: 'a', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9 },
        { id: 'chk_bbbbbbbbbbbbbbbbbbbbbbbb', text: 'b', index: 1, metadata: { content_type: 'table' }, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.8 },
      ]),
      embedder: makeEmbedder(),
    });
    const out = await r.retrieve(RetrieveParamsSchema.parse({ query: 'x' }));
    expect(out[0]!.content_type).toBe('text'); // default
    expect(out[1]!.content_type).toBe('table'); // metadata-sourced
  });

  it('test_cap_over_fetches_and_keeps_a_full_top_k (M10 /review ARCH-M10-01)', async () => {
    // Proves the over-fetch fix: with a candidate pool wider than top_k, cap=1
    // keeps a FULL top_k of DISTINCT documents (not a shrunk single chunk).
    const capturedLimits: unknown[] = [];
    const r = createVectorRetriever({
      pool: fakePool((_sql, params) => {
        capturedLimits.push(params[params.length - 1]); // LIMIT is the last bound param
        return [
          { id: 'chk_d1aaaaaaaaaaaaaaaaaaaaaa', text: 'a', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.99 },
          { id: 'chk_d1bbbbbbbbbbbbbbbbbbbbbb', text: 'b', index: 1, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.98 },
          { id: 'chk_d1cccccccccccccccccccccc', text: 'c', index: 2, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.97 },
          { id: 'chk_d2aaaaaaaaaaaaaaaaaaaaaa', text: 'd', index: 0, metadata: {}, document_id: 'doc_2aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd2', document_metadata: {}, score: 0.90 },
          { id: 'chk_d3aaaaaaaaaaaaaaaaaaaaaa', text: 'e', index: 0, metadata: {}, document_id: 'doc_3aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd3', document_metadata: {}, score: 0.85 },
        ];
      }),
      embedder: makeEmbedder(),
    });
    const out = await r.retrieve(RetrieveParamsSchema.parse({ query: 'x', top_k: 3, max_chunks_per_document: 1 }));
    // The SQL LIMIT was over-fetched (> top_k) because a knob was active...
    expect(Number(capturedLimits[0])).toBeGreaterThan(3);
    // ...so cap=1 still yields a full top_k of 3 DISTINCT documents (not 1 chunk).
    expect(out.map((c) => c.document_id)).toEqual([
      'doc_1aaaaaaaaaaaaaaaaaaaaaaa',
      'doc_2aaaaaaaaaaaaaaaaaaaaaaa',
      'doc_3aaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });

  it('test_recency_is_near_noop_when_all_chunks_same_age (M10 /review EC-2)', async () => {
    // Honest behavior pin: a batch-ingested corpus (identical created_at) gets an
    // equal recency term for every chunk, so recency_bias does NOT reorder — nobody
    // should later "fix" this into per-document recency.
    const SAME = new Date('2026-07-03T00:00:00Z');
    const r = createVectorRetriever({
      pool: fakePool(() => [
        { id: 'chk_hi1aaaaaaaaaaaaaaaaaaaaa', text: 'hi', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9, created_at: SAME },
        { id: 'chk_lo2aaaaaaaaaaaaaaaaaaaaa', text: 'lo', index: 0, metadata: {}, document_id: 'doc_2aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd2', document_metadata: {}, score: 0.5, created_at: SAME },
      ]),
      embedder: makeEmbedder(),
      now: () => SAME.getTime() + 3_600_000,
      recencyDecay: 1 - 1e-6, // strong decay, but same age ⇒ equal term ⇒ order held
    });
    const out = await r.retrieve(RetrieveParamsSchema.parse({ query: 'x', recency_bias: true }));
    expect(out.map((c) => c.id)).toEqual(['chk_hi1aaaaaaaaaaaaaaaaaaaaa', 'chk_lo2aaaaaaaaaaaaaaaaaaaaa']);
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

  it('test_max_chunks_per_document_concrete_value_no_longer_throws (M10 T1.2)', async () => {
    // M10 activated the previously-deferred knob: a concrete value now caps
    // (no-op here since each doc has one chunk) instead of throwing.
    const r = createVectorRetriever({
      pool: fakePool(() => [
        { id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa', text: 'a', index: 0, metadata: {}, document_id: 'doc_1aaaaaaaaaaaaaaaaaaaaaaa', document_name: 'd1', document_metadata: {}, score: 0.9 },
      ]),
      embedder: makeEmbedder(),
    });
    const params = {
      ...RetrieveParamsSchema.parse({ query: 'x' }),
      max_chunks_per_document: 5,
    };
    await expect(r.retrieve(params)).resolves.toHaveLength(1);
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
    expect(capturedSql).toContain('ORDER BY distance ASC, chunk_id ASC');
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
    expect(capturedSql).toContain('$1::halfvec(1536)');
    expect(typeof capturedParams[0]).toBe('string');
    expect(capturedParams[0]).toMatch(/^\[/);
    // Last param is top_k
    expect(capturedParams[capturedParams.length - 1]).toBe(5);
  });

  it('collection scope appends v.collection_id = $N to WHERE', async () => {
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
    expect(capturedSql).toContain('v.collection_id =');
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
    expect(capturedSql).toContain("metadata)->>$2::text = $3::text");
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
