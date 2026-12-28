import { describe, expect, it, vi } from 'vitest';

import {
  buildExactRetrieveSql,
  buildIndexedRetrieveSql,
  buildScopeProbeSql,
} from './_internal/build-retrieve-sql.js';
import { createVectorRetriever, EMBEDDINGS_DIM, EXACT_SCOPE_MAX_CHUNKS } from './vector-retriever.js';
import type { Embedder } from '../embedders/types.js';

const question = new Array(EMBEDDINGS_DIM).fill(0) as number[];
const embedder: Embedder = {
  provider: 'stub',
  model: 'stub-sql',
  embed: () => Promise.resolve(question),
  embedBatch: (texts) => Promise.resolve(texts.map(() => question)),
};

/** A pool that answers the scope probe with `scopeChunks` and records every statement. */
function recordingPool(scopeChunks: unknown, failure?: Error) {
  const statements: string[] = [];
  const query = vi.fn((sql: string) => {
    statements.push(sql);
    if (failure !== undefined && sql.includes('from_index')) return Promise.reject(failure);
    const probed = scopeChunks === undefined ? [] : [{ scope_chunks: scopeChunks }];
    return Promise.resolve({ rows: sql.includes('AS scope_chunks') ? probed : [] });
  });
  const release = vi.fn();
  const pool = { query, connect: () => Promise.resolve({ query, release }) };
  return { statements, release, pool: pool as unknown as Parameters<typeof createVectorRetriever>[0]['pool'] };
}

const params = {
  query: 'probe',
  strategy: 'vector' as const,
  top_k: 3,
  rerank: false,
  recency_bias: false,
  collection: 'col_1',
  workspaceId: 'ws_1',
};
const placeholders = { vecPh: '$1', wherePh: '', collPh: '$2', wsPh: '$3', limitPh: '$4' };

describe('the statements of the vector search', () => {
  it.each([
    ['exact', buildExactRetrieveSql],
    ['through the index', buildIndexedRetrieveSql],
  ])('%s: stays in the collection and the workspace, and out of the trash', (_name, build) => {
    const sql = build(placeholders);
    const readings = sql.split('FROM passage_vectors v').slice(1);

    expect(readings.length).toBeGreaterThan(0);
    for (const reading of readings) {
      expect(reading).toContain('v.collection_id = $2 AND v.workspace_id = $3');
      expect(reading).toContain('d.deleted_at IS NULL');
      expect(reading).not.toContain('JOIN chunks c ON c.workspace_id');
    }
  });

  it.each([
    ['exact', buildExactRetrieveSql],
    ['through the index', buildIndexedRetrieveSql],
  ])('%s: applies the metadata filter before the ranking', (_name, build) => {
    for (const reading of build({ ...placeholders, wherePh: "c.metadata->>'lang' = $5" }).split('FROM passage_vectors v').slice(1)) {
      const ranked = reading.slice(0, reading.indexOf('LIMIT'));
      expect(ranked).toContain('JOIN chunks c ON c.workspace_id = v.workspace_id AND c.id = v.chunk_id');
      expect(ranked).toContain("c.metadata->>'lang' = $5 AND v.collection_id = $2");
    }
  });

  it('has no condition when the request names no scope', () => {
    expect(buildExactRetrieveSql({ vecPh: '$1', wherePh: '', limitPh: '$2' })).not.toContain('WHERE');
    expect(buildScopeProbeSql({ limitPh: '$1' })).not.toContain('WHERE');
  });

  it('counts the scope up to a limit', () => {
    const sql = buildScopeProbeSql({ collPh: '$1', wsPh: '$2', limitPh: '$3' });

    expect(sql).toContain('WHERE v.collection_id = $1 AND v.workspace_id = $2');
    expect(sql).toContain('LIMIT $3');
  });
});

describe('the choice of the statement', () => {
  it('ranks the whole scope up to the bound', async () => {
    const { statements, pool } = recordingPool(EXACT_SCOPE_MAX_CHUNKS);

    await createVectorRetriever({ pool, embedder }).retrieve(params);

    expect(statements).toHaveLength(2);
    expect(statements[1]).toBe(buildExactRetrieveSql(placeholders));
  });

  // The driver hands a bigint over as text.
  it.each([EXACT_SCOPE_MAX_CHUNKS + 1, String(EXACT_SCOPE_MAX_CHUNKS + 1)])(
    'goes through the index above it, in a transaction of its own (%j)',
    async (scopeChunks) => {
      const { statements, release, pool } = recordingPool(scopeChunks);

      await createVectorRetriever({ pool, embedder }).retrieve(params);

      expect(statements[1]).toBe('BEGIN');
      expect(statements[2]).toContain('hnsw.iterative_scan');
      expect(statements.slice(3)).toEqual([buildIndexedRetrieveSql(placeholders), 'COMMIT']);
      expect(release).toHaveBeenCalledTimes(1);
    },
  );

  it('gives the connection back when the search through the index fails', async () => {
    const { statements, release, pool } = recordingPool(EXACT_SCOPE_MAX_CHUNKS + 1, new Error('out of memory'));

    await expect(createVectorRetriever({ pool, embedder }).retrieve(params)).rejects.toThrow('out of memory');

    expect(statements.at(-1)).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('refuses a probe that answers no count', async () => {
    const { pool } = recordingPool(undefined);

    await expect(createVectorRetriever({ pool, embedder }).retrieve(params)).rejects.toThrow(/scope probe/);
  });
});
