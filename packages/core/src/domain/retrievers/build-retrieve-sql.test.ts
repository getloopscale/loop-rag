import { describe, expect, it, vi } from 'vitest';

import {
  buildRetrieveSql,
  buildScopeProbeSql,
  buildScopedExactRetrieveSql,
} from './_internal/build-retrieve-sql.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { createVectorRetriever, EMBEDDINGS_DIM, EXACT_SCOPE_MAX_CHUNKS } from './vector-retriever.js';
import type { Embedder } from '../embedders/types.js';

describe('buildRetrieveSql (R1.4.x.2 T1.1 / F-2)', () => {
  it('buildRetrieveSql_returns_expected_template_no_filter', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: '',
      limitPh: '$2',
    });
    expect(sql).toContain('SELECT');
    expect(sql).toContain('FROM embeddings e');
    expect(sql).toContain('JOIN chunks c ON c.id = e.chunk_id');
    expect(sql).toContain('JOIN documents d ON d.id = c.document_id');
    expect(sql).toContain('1 - (e.vector <=> $1::vector) AS score');
    expect(sql).toContain('ORDER BY e.vector <=> $1::vector ASC, c.id ASC');
    expect(sql).toContain('LIMIT $2');
    expect(sql).not.toContain('WHERE');
  });

  it('buildRetrieveSql_includes_filter_when_provided', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: 'c.metadata @> $3::jsonb',
      limitPh: '$4',
    });
    expect(sql).toContain('WHERE c.metadata @> $3::jsonb');
    expect(sql).not.toContain('c.collection_id');
  });

  it('buildRetrieveSql_includes_collection_predicate_when_provided', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: '',
      collPh: '$2',
      limitPh: '$3',
    });
    expect(sql).toContain('WHERE c.collection_id = $2');
  });

  it('buildRetrieveSql_combines_filter_and_collection_with_AND', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: 'c.metadata @> $2::jsonb',
      collPh: '$3',
      limitPh: '$4',
    });
    expect(sql).toContain('WHERE c.metadata @> $2::jsonb AND c.collection_id = $3');
  });

  // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
  it('buildRetrieveSql_includes_workspace_predicate_when_provided', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: '',
      collPh: '$2',
      wsPh: '$3',
      limitPh: '$4',
    });
    expect(sql).toContain('WHERE c.collection_id = $2 AND c.workspace_id = $3');
  });

  it('buildRetrieveSql_omits_workspace_predicate_when_absent', () => {
    const sql = buildRetrieveSql({
      vecPh: '$1',
      wherePh: '',
      collPh: '$2',
      limitPh: '$3',
    });
    expect(sql).not.toContain('c.workspace_id');
  });

  it('EC-1: buildRetrieveSql_output_matches_vector_retriever_emitted_sql', async () => {
    // EC-1 absorbed: spy on pool.query, capture the SQL emitted by the
    // production vector-retriever. Compare byte-for-byte against the SQL
    // produced by buildRetrieveSql() called with the SAME placeholders the
    // production code computed. Closes F-2 structurally — any future drift
    // in the production template would diverge from the helper output and
    // fail this test.
    const captured: { sql?: string } = {};
    const fakePool = {
      query: vi.fn(async (sql: string, _params: unknown[]) => {
        // The scope probe comes first; a scope above the bound keeps the index path.
        if (sql.includes('AS scope_chunks')) {
          return { rows: [{ scope_chunks: EXACT_SCOPE_MAX_CHUNKS + 1 }] };
        }
        captured.sql = sql;
        return { rows: [] };
      }),
    };
    const embedder: Embedder = {
      provider: 'stub',
      model: 'stub-sql',
      async embed(_q: string): Promise<number[]> {
        return new Array(EMBEDDINGS_DIM).fill(0) as number[];
      },
      async embedBatch(qs: string[]): Promise<number[][]> {
        return qs.map(() => new Array(EMBEDDINGS_DIM).fill(0) as number[]);
      },
    };
    const retriever = createVectorRetriever({
      pool: fakePool as unknown as Parameters<typeof createVectorRetriever>[0]['pool'],
      embedder,
    });
    await retriever.retrieve({
      query: 'probe',
      strategy: 'vector',
      top_k: 3,
      rerank: false,
      recency_bias: false,
    });
    // Production SQL was emitted with placeholders: $1 = vec, $2 = top_k
    // (no filter, no collection). Build the expected SQL via the helper
    // with the SAME ParamBuilder layout.
    const builder = new ParamBuilder();
    const vecPh = builder.bind('vec-placeholder');
    const limitPh = builder.bind(3);
    const expectedSql = buildRetrieveSql({
      vecPh,
      wherePh: '',
      limitPh,
    });
    expect(captured.sql).toBe(expectedSql);
  });
});

const stubSqlEmbedder: Embedder = {
  provider: 'stub',
  model: 'stub-sql',
  async embed(_q: string): Promise<number[]> {
    return new Array(EMBEDDINGS_DIM).fill(0) as number[];
  },
  async embedBatch(qs: string[]): Promise<number[][]> {
    return qs.map(() => new Array(EMBEDDINGS_DIM).fill(0) as number[]);
  },
};

/** A pool that answers the scope probe with `scopeChunks` and records every statement. */
function recordingPool(scopeChunks: unknown): { statements: string[]; pool: Parameters<typeof createVectorRetriever>[0]['pool'] } {
  const statements: string[] = [];
  const pool = {
    query: vi.fn(async (sql: string, _params: unknown[]) => {
      statements.push(sql);
      if (sql.includes('AS scope_chunks')) {
        return { rows: scopeChunks === undefined ? [] : [{ scope_chunks: scopeChunks }] };
      }
      return { rows: [] };
    }),
  };
  return { statements, pool: pool as unknown as Parameters<typeof createVectorRetriever>[0]['pool'] };
}

const retrieveParams = {
  query: 'probe',
  strategy: 'vector' as const,
  top_k: 3,
  rerank: false,
  recency_bias: false,
};

describe('scoped exact retrieval', () => {
  it('ranks inside a materialized scope, where no ordered index scan can drop its rows', () => {
    const sql = buildScopedExactRetrieveSql({ vecPh: '$1', wherePh: '', wsPh: '$2', limitPh: '$3' });

    expect(sql).toContain('WITH scoped AS MATERIALIZED');
    expect(sql).toContain('e.vector <=> $1::vector AS distance');
    expect(sql).toContain('WHERE c.workspace_id = $2');
    expect(sql).toContain('ORDER BY distance ASC, chunk_id ASC');
    expect(sql).toContain('LIMIT $3');
    expect(sql).toContain('1 - n.distance AS score');
  });

  it('carries the metadata filter and the collection into the scope', () => {
    const sql = buildScopedExactRetrieveSql({
      vecPh: '$1',
      wherePh: "(c.metadata->>'lang') = $2",
      collPh: '$3',
      limitPh: '$4',
    });

    expect(sql).toContain("WHERE (c.metadata->>'lang') = $2 AND c.collection_id = $3");
  });

  it('probes the scope by the collection and the workspace, bounded by the limit', () => {
    const sql = buildScopeProbeSql({ collPh: '$1', wsPh: '$2', limitPh: '$3' });

    expect(sql).toContain('AS scope_chunks');
    expect(sql).toContain('WHERE c.collection_id = $1 AND c.workspace_id = $2');
    expect(sql).toContain('LIMIT $3');
  });

  it('probes every visible chunk when the request names no scope', () => {
    const sql = buildScopeProbeSql({ limitPh: '$1' });

    expect(sql).not.toContain('WHERE');
    expect(sql).toContain('LIMIT $1');
  });

  it('retrieves exactly when the scope is at the bound', async () => {
    const { statements, pool } = recordingPool(EXACT_SCOPE_MAX_CHUNKS);
    const retriever = createVectorRetriever({ pool, embedder: stubSqlEmbedder });

    await retriever.retrieve(retrieveParams);

    expect(statements).toHaveLength(2);
    expect(statements[1]).toBe(buildScopedExactRetrieveSql({ vecPh: '$1', wherePh: '', limitPh: '$2' }));
  });

  it('retrieves through the index when the scope is above the bound', async () => {
    const { statements, pool } = recordingPool(EXACT_SCOPE_MAX_CHUNKS + 1);
    const retriever = createVectorRetriever({ pool, embedder: stubSqlEmbedder });

    await retriever.retrieve(retrieveParams);

    expect(statements[1]).toBe(buildRetrieveSql({ vecPh: '$1', wherePh: '', limitPh: '$2' }));
  });

  it('reads the count the driver returns as text', async () => {
    const { statements, pool } = recordingPool(String(EXACT_SCOPE_MAX_CHUNKS + 1));
    const retriever = createVectorRetriever({ pool, embedder: stubSqlEmbedder });

    await retriever.retrieve(retrieveParams);

    expect(statements[1]).toBe(buildRetrieveSql({ vecPh: '$1', wherePh: '', limitPh: '$2' }));
  });

  it('refuses a probe that answers no count', async () => {
    const { pool } = recordingPool(undefined);
    const retriever = createVectorRetriever({ pool, embedder: stubSqlEmbedder });

    await expect(retriever.retrieve(retrieveParams)).rejects.toThrow(/scope probe/);
  });
});
