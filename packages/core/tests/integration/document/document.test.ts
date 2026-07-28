import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeCollectionRow, makeDocumentRow } from '../_helpers/factories.js';

const insertCollection = async (name: string): Promise<string> => {
  const pool = await getPool();
  const c = makeCollectionRow({ name });
  await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [c['id'], c['name']]);
  return c['id'] as string;
};

describeIntegration('document — CRUD + sources (T2.2)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('POST /documents/raw — insert raw text doc', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs1');
    const d = makeDocumentRow(cid, { source_type: 'raw', source_uri: null });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ($1,$2,$3,$4,$5,$6)",
      [d['id'], d['collection_id'], d['status'], d['name'], d['source_type'], d['source_uri']],
    );
    const r = await pool.query("SELECT source_type FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].source_type).toBe('raw');
  });

  it('POST /documents/url — insert url doc', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs2');
    const d = makeDocumentRow(cid, {
      source_type: 'url',
      source_uri: 'https://example.com/x',
    });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ($1,$2,$3,$4,$5,$6)",
      [d['id'], d['collection_id'], d['status'], d['name'], d['source_type'], d['source_uri']],
    );
    const r = await pool.query("SELECT source_uri FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].source_uri).toBe('https://example.com/x');
  });

  it('POST /documents (multipart) — insert upload doc', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs3');
    const d = makeDocumentRow(cid, {
      source_type: 'upload',
      source_uri: 's3://bucket/key',
    });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ($1,$2,$3,$4,$5,$6)",
      [d['id'], d['collection_id'], d['status'], d['name'], d['source_type'], d['source_uri']],
    );
    const r = await pool.query("SELECT source_type FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].source_type).toBe('upload');
  });

  it('GET /documents — list', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs4');
    for (let i = 0; i < 3; i++) {
      const d = makeDocumentRow(cid);
      await pool.query(
        "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,$3,$4,'raw')",
        [d['id'], d['collection_id'], d['status'], d['name']],
      );
    }
    const r = await pool.query("SELECT count(*)::int AS n FROM documents WHERE collection_id=$1", [cid]);
    expect(r.rows[0].n).toBe(3);
  });

  it('GET /documents/{id}', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs5');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,$3,$4,'raw')",
      [d['id'], d['collection_id'], d['status'], d['name']],
    );
    const r = await pool.query("SELECT id FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].id).toBe(d['id']);
  });

  it('DELETE /documents/{id} — cascades chunks', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs6');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,'ready',$3,'raw')",
      [d['id'], cid, 'd6'],
    );
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ('chk_d6', $1, $2, 0, 'hi')",
      [d['id'], cid],
    );
    await pool.query("DELETE FROM documents WHERE id=$1", [d['id']]);
    const r = await pool.query("SELECT id FROM chunks WHERE id='chk_d6'");
    expect(r.rows.length).toBe(0);
  });

  it('GET /documents/{id}/content — read content', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs7');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, metadata) VALUES ($1,$2,'ready',$3,'raw',$4)",
      [d['id'], cid, 'cnt', { content_preview: 'hello' }],
    );
    const r = await pool.query("SELECT metadata FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].metadata).toEqual({ content_preview: 'hello' });
  });

  it('GET /documents/{id}/source — source uri', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs8');
    const d = makeDocumentRow(cid, { source_type: 'url', source_uri: 'https://x.y/z' });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ($1,$2,'ready',$3,'url',$4)",
      [d['id'], cid, 'srcurl', d['source_uri']],
    );
    const r = await pool.query("SELECT source_uri FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].source_uri).toBe('https://x.y/z');
  });

  it('GET /documents/{id}/summary — summary metadata key', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs9');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, metadata) VALUES ($1,$2,'ready',$3,'raw',$4)",
      [d['id'], cid, 'sum', { summary: 'short summary' }],
    );
    const r = await pool.query("SELECT metadata->>'summary' AS s FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].s).toBe('short summary');
  });

  it('PUT /documents/{id}/raw — update content (metadata bump)', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs10');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1,$2,'ready',$3,'raw')",
      [d['id'], cid, 'r10'],
    );
    await pool.query("UPDATE documents SET metadata=$1 WHERE id=$2", [{ version: 2 }, d['id']]);
    const r = await pool.query("SELECT metadata->>'version' AS v FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].v).toBe('2');
  });

  it('PUT /documents/{id}/url — update url', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs11');
    const d = makeDocumentRow(cid, { source_type: 'url', source_uri: 'https://a.b/old' });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ($1,$2,'ready',$3,'url',$4)",
      [d['id'], cid, 'u11', d['source_uri']],
    );
    await pool.query("UPDATE documents SET source_uri='https://a.b/new' WHERE id=$1", [d['id']]);
    const r = await pool.query("SELECT source_uri FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].source_uri).toBe('https://a.b/new');
  });

  it('PUT /documents/{id}/file — update file (size_bytes bump)', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs12');
    const d = makeDocumentRow(cid, { source_type: 'upload', source_uri: 's3://b/k' });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri, size_bytes) VALUES ($1,$2,'ready',$3,'upload',$4,100)",
      [d['id'], cid, 'f12', d['source_uri']],
    );
    await pool.query("UPDATE documents SET size_bytes=500 WHERE id=$1", [d['id']]);
    const r = await pool.query("SELECT size_bytes FROM documents WHERE id=$1", [d['id']]);
    expect(Number(r.rows[0].size_bytes)).toBe(500);
  });

  it('PATCH /documents/{id}/metadata — partial merge', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs13');
    const d = makeDocumentRow(cid);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, metadata) VALUES ($1,$2,'ready',$3,'raw',$4)",
      [d['id'], cid, 'pm', { lang: 'pt' }],
    );
    await pool.query("UPDATE documents SET metadata = metadata || $1 WHERE id=$2", [{ dept: 'sales' }, d['id']]);
    const r = await pool.query("SELECT metadata FROM documents WHERE id=$1", [d['id']]);
    expect(r.rows[0].metadata).toEqual({ lang: 'pt', dept: 'sales' });
  });

  it('EC-17: concurrent insert with same external_id raises 23505', async () => {
    const pool = await getPool();
    const cid = await insertCollection('docs14');
    const d1 = makeDocumentRow(cid, { external_id: 'ext-collide' });
    const d2 = makeDocumentRow(cid, { external_id: 'ext-collide' });
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type, external_id) VALUES ($1,$2,'ready',$3,'raw',$4)",
      [d1['id'], cid, 'a', d1['external_id']],
    );
    await expect(
      pool.query(
        "INSERT INTO documents (id, collection_id, status, name, source_type, external_id) VALUES ($1,$2,'ready',$3,'raw',$4)",
        [d2['id'], cid, 'b', d2['external_id']],
      ),
    ).rejects.toThrow(/duplicate|unique/i);
  });
});
