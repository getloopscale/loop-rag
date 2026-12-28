/** The search of one customer among many: what it finds does not depend on the others (#217). */
import type { Embedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createVectorRetriever } from '../../../src/domain/retrievers/index.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const DIMENSIONS = 1536;

/** The same numbers on every run. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** A vector near `center`: the smaller `spread`, the nearer. */
function near(center: readonly number[], spread: number, random: () => number): number[] {
  return center.map((value) => value + (random() - 0.5) * spread);
}

const random = randomFrom(7);
const question = Array.from({ length: DIMENSIONS }, () => random() - 0.5);
const embedder: Embedder = {
  provider: 'stub',
  model: 'stub',
  embed: () => Promise.resolve(question),
  embedBatch: (texts) => Promise.resolve(texts.map(() => question)),
};
const INDEXED = 10;
/** Ids in the form the contract asks for, that say whose they are. */
const idOf = (kind: 'chk' | 'doc', name: string): string => `${kind}_${name.replace(/[^a-z0-9]/g, '').padEnd(24, 'x')}`;
const passage = (name: string, i: number): string => idOf('chk', `${name}n${i}`);
const params = { query: 'q', strategy: 'vector' as const, top_k: 10, rerank: false, recency_bias: false };

describeIntegration('vector search of a workspace among others', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;

  beforeEach(async () => {
    pool = await getPool();
  });

  async function store(workspace: string, count: number, spread: number, prefix = 'p'): Promise<void> {
    const name = `${workspace}${prefix}`;
    const id = idOf('doc', name);
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [workspace]);
    await pool.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $1, $1) ON CONFLICT DO NOTHING', [workspace]);
    await pool.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash)
       VALUES ($1, $2, $2, 'ready', $1, 'raw', $1)`,
      [id, workspace],
    );
    const rows = Array.from({ length: count }, (_, i) => ({ id: passage(name, i), i, vector: JSON.stringify(near(question, spread, random)) }));
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
       SELECT r->>'id', $2, $3, $3, (r->>'i')::int, 'text' FROM jsonb_array_elements($1::jsonb) r`,
      [JSON.stringify(rows), id, workspace],
    );
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       SELECT r->>'id', r->>'id', 'stub', 'stub', ${DIMENSIONS}, (r->>'vector')::vector FROM jsonb_array_elements($1::jsonb) r`,
      [JSON.stringify(rows)],
    );
  }
  /** Building the index once is much faster than adding the rows to it one by one. */
  const index = async (): Promise<void> => {
    await pool.query('DROP INDEX passage_vectors_nearest');
    await pool.query('UPDATE passage_vectors SET in_index = true');
    await ensureHnswIndex(pool);
  };
  const search = async (workspaceId: string, exactScopeMax?: number): Promise<string[]> => {
    const retriever = createVectorRetriever({ pool: pinnedToIndex(), embedder, ...(exactScopeMax === undefined ? {} : { exactScopeMax }) });
    return (await retriever.retrieve({ ...params, workspaceId, collection: workspaceId })).map((found) => found.id);
  };
  /** With so few rows PostgreSQL would rather sort them all, so the test takes that choice away. */
  const pinnedToIndex = (): Pool =>
    ({
      query: (sql: string, values?: unknown[]) => pool.query(sql, values),
      connect: async () => {
        const client = await pool.connect();
        return {
          release: () => client.release(),
          query: async (sql: string, values?: unknown[]) => {
            const result = await client.query(sql, values);
            if (sql === 'BEGIN') await client.query('SET LOCAL enable_sort = off; SET LOCAL enable_seqscan = off');
            return result;
          },
        };
      },
    }) as unknown as Pool;
  /** Another workspace whose vectors are in the same partition as the ones of `workspace`. */
  const neighbourOf = async (workspace: string): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT 'other_' || g AS id FROM generate_series(1, 2000) g
        WHERE satisfies_hash_partition('passage_vectors'::regclass, 32, (
                SELECT n FROM generate_series(0, 31) n WHERE satisfies_hash_partition('passage_vectors'::regclass, 32, n, $1::text)
              ), 'other_' || g) LIMIT 1`,
      [workspace],
    );
    return rows[0]!.id;
  };

  it('finds the nearest passages of the workspace when others in its partition have nearer ones', async () => {
    await store('small', 60, 1.5);
    // 600 passages, each nearer to the question than all of the workspace that asks.
    await store(await neighbourOf('small'), 600, 0.2);
    await index();

    const whole = await search('small');
    expect(whole).toHaveLength(10);
    const throughIndex = await search('small', INDEXED);
    expect(throughIndex.filter((id) => whole.includes(id)).length).toBeGreaterThanOrEqual(9);
  });

  it('finds the passages that are not in the index yet', async () => {
    await store('big', 100, 1.5);
    await index();
    await store('big', 5, 0.2, 'new');

    const found = await search('big', INDEXED);
    expect(found.slice(0, 5).sort()).toEqual([0, 1, 2, 3, 4].map((i) => passage('bignew', i)));
    expect(found).toHaveLength(10);
  });

  it('leaves out the passages of a document in the trash, on both sides', async () => {
    await store('big', 100, 1.5);
    await store('big', 5, 0.2, 'gone');
    await index();
    await store('big', 5, 0.2, 'gone_too');
    await pool.query(`UPDATE documents SET deleted_at = now() WHERE id LIKE 'doc_biggone%'`);

    for (const bound of [undefined, INDEXED]) {
      const found = await search('big', bound);
      expect(found).toHaveLength(10);
      expect(found.filter((id) => id.includes('biggone'))).toEqual([]);
    }
  });

  it('keeps the vectors in step with what the previous release writes in `embeddings`', async () => {
    await store('one', 3, 1.5);
    const copies = async () =>
      (
        await pool.query<{ chunk_id: string; same: boolean }>(
          `SELECT v.chunk_id, v.vector = e.vector::halfvec(${DIMENSIONS}) AS same
             FROM passage_vectors v JOIN embeddings e ON e.chunk_id = v.chunk_id ORDER BY 1`,
        )
      ).rows;
    expect(await copies()).toEqual([0, 1, 2].map((i) => ({ chunk_id: passage('onep', i), same: true })));

    await pool.query(`UPDATE embeddings SET vector = $1 WHERE chunk_id = $2`, [JSON.stringify(question), passage('onep', 1)]);
    await pool.query('DELETE FROM chunks WHERE id = $1', [passage('onep', 2)]);
    expect(await copies()).toEqual([0, 1].map((i) => ({ chunk_id: passage('onep', i), same: true })));
    expect((await pool.query('SELECT 1 FROM passage_vectors')).rowCount).toBe(2);
  });
});
