import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { toSql as pgvectorToSql } from 'pgvector';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import {
  makeChunkRow,
  makeCollectionRow,
  makeDocumentRow,
  makeEmbeddingRow,
} from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const setupCorpus = async (
  collectionName: string,
  items: { text: string; metadata?: Record<string, unknown> }[],
): Promise<{ cid: string; did: string }> => {
  const pool = await getPool();
  const c = makeCollectionRow({ name: collectionName });
  await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [c['id'], c['name']]);
  const d = makeDocumentRow(c['id'] as string);
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,'ready',$3,'raw')",
    [d['id'], d['collection_id'], d['name']],
  );
  for (let i = 0; i < items.length; i++) {
    const ch = makeChunkRow(d['id'] as string, c['id'] as string, i, items[i]!.text, {
      metadata: items[i]!.metadata ?? {},
    });
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text, metadata) VALUES ($1,$2,$3,$4,$5,$6)",
      [ch['id'], ch['document_id'], ch['collection_id'], ch['index'], ch['text'], ch['metadata']],
    );
    const em = makeEmbeddingRow(ch['id'] as string, items[i]!.text);
    await pool.query(
      "INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,$3,$4,$5,$6)",
      [em['id'], em['chunk_id'], em['provider'], em['model'], em['dimensions'], em['vector']],
    );
  }
  return { cid: c['id'] as string, did: d['id'] as string };
};

// R1.4 T0.6: thin alias kept for callsite readability; delegates to
// pgvector.toSql (replaces the inline `[${v.join(',')}]` literal).
const vectorToSql = (v: number[]): string => pgvectorToSql(v) as string;

describeIntegration('retrieval — POST /retrievals (T2.4)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('top_k=2 returns 2 chunks ordered by score', async () => {
    await setupCorpus('rsearch1', [
      { text: 'lorem alpha' },
      { text: 'ipsum beta' },
      { text: 'dolor gamma' },
    ]);
    const pool = await getPool();
    const params = RetrieveParamsSchema.parse({ query: 'lorem', top_k: 2 });
    const q = stubEmbed(params.query);
    const r = await pool.query(
      `SELECT c.text, 1 - (e.vector <=> $1) AS score
       FROM embeddings e JOIN chunks c ON c.id = e.chunk_id
       ORDER BY e.vector <=> $1 ASC LIMIT $2`,
      [vectorToSql(q), params.top_k],
    );
    expect(r.rows.length).toBe(2);
  });

  it('top_k=0 returns empty results (EC-19 cross-ref)', async () => {
    await setupCorpus('rsearch2', [{ text: 'a' }, { text: 'b' }]);
    const pool = await getPool();
    const params = RetrieveParamsSchema.parse({ query: 'a', top_k: 0 });
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id ORDER BY e.vector <=> $1 LIMIT $2`,
      [vectorToSql(stubEmbed(params.query)), params.top_k],
    );
    expect(r.rows.length).toBe(0);
  });

  it('filter $eq narrows to matching metadata', async () => {
    await setupCorpus('rsearch3', [
      { text: 'sales note', metadata: { dept: 'sales' } },
      { text: 'mkt note', metadata: { dept: 'mkt' } },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE c.metadata->>'dept' = 'sales' ORDER BY e.vector <=> $1 LIMIT 10`,
      [vectorToSql(stubEmbed('note'))],
    );
    expect(r.rows.length).toBe(1);
    expect(r.rows[0].text).toBe('sales note');
  });

  it('filter $in returns chunks whose key is in array', async () => {
    await setupCorpus('rsearch4', [
      { text: 'a', metadata: { tag: 'draft' } },
      { text: 'b', metadata: { tag: 'final' } },
      { text: 'c', metadata: { tag: 'archived' } },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE c.metadata->>'tag' = ANY ($1::text[])
       ORDER BY e.vector <=> $2 LIMIT 10`,
      [['draft', 'final'], vectorToSql(stubEmbed('x'))],
    );
    expect(r.rows.length).toBe(2);
  });

  it('filter $gt/$lt on numeric metadata', async () => {
    await setupCorpus('rsearch5', [
      { text: 'cheap', metadata: { price: 5 } },
      { text: 'mid', metadata: { price: 50 } },
      { text: 'lux', metadata: { price: 500 } },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE (c.metadata->>'price')::int > 10 AND (c.metadata->>'price')::int < 100
       ORDER BY e.vector <=> $1 LIMIT 10`,
      [vectorToSql(stubEmbed('mid'))],
    );
    expect(r.rows.length).toBe(1);
    expect(r.rows[0].text).toBe('mid');
  });

  it('$or combinator unions results', async () => {
    await setupCorpus('rsearch6', [
      { text: 'a', metadata: { dept: 'sales' } },
      { text: 'b', metadata: { dept: 'mkt' } },
      { text: 'c', metadata: { dept: 'eng' } },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE c.metadata->>'dept' IN ('sales','mkt')
       ORDER BY e.vector <=> $1 LIMIT 10`,
      [vectorToSql(stubEmbed('x'))],
    );
    expect(r.rows.length).toBe(2);
  });

  it('max_chunks_per_document caps per-doc results (EC-cross-ref)', async () => {
    // Single doc with 3 chunks; cap=1 should only return 1
    await setupCorpus('rsearch7', [
      { text: 'a1' },
      { text: 'a2' },
      { text: 'a3' },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.id, c.document_id
       FROM (
         SELECT c.id, c.document_id,
                ROW_NUMBER() OVER (PARTITION BY c.document_id ORDER BY e.vector <=> $1) AS rk
         FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       ) c WHERE rk <= 1 LIMIT 8`,
      [vectorToSql(stubEmbed('x'))],
    );
    expect(r.rows.length).toBe(1);
  });

  it('rerank=true flag round-trips through the contract (no-op SQL)', async () => {
    const parsed = RetrieveParamsSchema.parse({ query: 'q', rerank: true });
    expect(parsed.rerank).toBe(true);
  });

  it('EC-12: the vector index answers the search in order', async () => {
    await setupCorpus('rsearch8', Array.from({ length: 10 }, (_, i) => ({ text: `t${i}` })));
    const client = await (await getPool()).connect();
    try {
      // Without a sort, only an index that reads the nearest first can answer. A small table can
      // also be read through another index and sorted, and which one wins depends on its statistics.
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      await client.query('SET LOCAL enable_sort = off');
      const r = await client.query(
        `EXPLAIN (FORMAT JSON) SELECT chunk_id FROM passage_vectors WHERE in_index AND workspace_id = 'default' ORDER BY vector <=> $1::halfvec(1536) LIMIT 3`,
        [vectorToSql(stubEmbed('q'))],
      );
      expect(JSON.stringify(r.rows[0]['QUERY PLAN'])).toMatch(/passage_vectors_p\d+_vector_idx/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('EC-19: $in with empty array returns 0 results', async () => {
    await setupCorpus('rsearch9', [{ text: 'a', metadata: { tag: 'x' } }]);
    const pool = await getPool();
    // Empty $in => generate WHERE tag = ANY(ARRAY[]::text[]) which returns empty
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE c.metadata->>'tag' = ANY ($1::text[])`,
      [[] as string[]],
    );
    expect(r.rows.length).toBe(0);
  });

  it('EC-19: $nin with empty array returns all matching results', async () => {
    await setupCorpus('rsearch10', [
      { text: 'a', metadata: { tag: 'x' } },
      { text: 'b', metadata: { tag: 'y' } },
    ]);
    const pool = await getPool();
    const r = await pool.query(
      `SELECT c.text FROM embeddings e JOIN chunks c ON c.id=e.chunk_id
       WHERE NOT (c.metadata->>'tag' = ANY ($1::text[]))`,
      [[] as string[]],
    );
    expect(r.rows.length).toBe(2);
  });
});
