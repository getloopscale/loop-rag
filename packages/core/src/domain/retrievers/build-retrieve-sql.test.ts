import { describe, expect, it, vi } from 'vitest';

import { buildRetrieveSql } from './_internal/build-retrieve-sql.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { createVectorRetriever, EMBEDDINGS_DIM } from './vector-retriever.js';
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
