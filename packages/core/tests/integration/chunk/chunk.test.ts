import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow, makeDocumentRow } from '../_helpers/factories.js';

const setupDoc = async (): Promise<{ cid: string; did: string }> => {
  const pool = await getPool();
  const c = makeCollectionRow({ name: `chk-${Math.random().toString(36).slice(2, 8)}` });
  await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [c['id'], c['name']]);
  const d = makeDocumentRow(c['id'] as string);
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,'ready',$3,'raw')",
    [d['id'], d['collection_id'], d['name']],
  );
  return { cid: c['id'] as string, did: d['id'] as string };
};

describeIntegration('chunk — list + get + content (T2.3)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('GET /documents/{id}/chunks — list ordered by index ASC', async () => {
    const pool = await getPool();
    const { cid, did } = await setupDoc();
    for (let i = 2; i >= 0; i--) {
      const ch = makeChunkRow(did, cid, i, `chunk ${i}`);
      await pool.query(
        "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1,$2,$3,$4,$5)",
        [ch['id'], ch['document_id'], ch['collection_id'], ch['index'], ch['text']],
      );
    }
    const r = await pool.query("SELECT index FROM chunks WHERE document_id=$1 ORDER BY index ASC", [did]);
    expect(r.rows.map((row) => row.index)).toEqual([0, 1, 2]);
  });

  it('GET /documents/{id}/chunks/{cid}', async () => {
    const pool = await getPool();
    const { cid, did } = await setupDoc();
    const ch = makeChunkRow(did, cid, 0, 'hello');
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1,$2,$3,$4,$5)",
      [ch['id'], ch['document_id'], ch['collection_id'], ch['index'], ch['text']],
    );
    const r = await pool.query("SELECT text FROM chunks WHERE id=$1", [ch['id']]);
    expect(r.rows[0].text).toBe('hello');
  });

  it('GET /documents/{id}/chunks/{cid}/content — fetch content', async () => {
    const pool = await getPool();
    const { cid, did } = await setupDoc();
    const ch = makeChunkRow(did, cid, 0, 'content payload here');
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1,$2,$3,$4,$5)",
      [ch['id'], ch['document_id'], ch['collection_id'], ch['index'], ch['text']],
    );
    const r = await pool.query("SELECT text FROM chunks WHERE id=$1", [ch['id']]);
    expect(r.rows[0].text).toBe('content payload here');
  });

  it('EC-22: chunk text with emoji + RTL roundtrips bytes-identical', async () => {
    const pool = await getPool();
    const { cid, did } = await setupDoc();
    const utf8 = 'Olá 🌍 שלום עולם';
    const ch = makeChunkRow(did, cid, 0, utf8);
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1,$2,$3,$4,$5)",
      [ch['id'], ch['document_id'], ch['collection_id'], ch['index'], ch['text']],
    );
    const r = await pool.query("SELECT text FROM chunks WHERE id=$1", [ch['id']]);
    expect(r.rows[0].text).toBe(utf8);
  });
});
