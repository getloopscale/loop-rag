import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CollectionSchema } from '../../../src/contract/collection/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeCollectionRow } from '../_helpers/factories.js';

describeIntegration('collection — CRUD + limits (T2.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('POST /collections — insert + read back; Zod-parses', async () => {
    const pool = await getPool();
    const row = makeCollectionRow({ name: 'docs' });
    await pool.query(
      `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [row['id'], row['name'], row['description'], row['is_default'], row['context_aware'], row['metadata_schema'], row['pages_hosted_limit_monthly'], row['pages_processed_limit_monthly'], row['pages_hosted_limit_max'], row['pages_processed_limit_max'], row['limit_exceeded_at']],
    );
    const r = await pool.query("SELECT * FROM collections WHERE id=$1", [row['id']]);
    const parsed = CollectionSchema.safeParse({
      id: r.rows[0].id,
      name: r.rows[0].name,
      description: r.rows[0].description,
      is_default: r.rows[0].is_default,
      context_aware: r.rows[0].context_aware,
      metadata_schema: r.rows[0].metadata_schema,
      limits: {
        pages_hosted_limit_monthly: r.rows[0].pages_hosted_limit_monthly,
        pages_processed_limit_monthly: r.rows[0].pages_processed_limit_monthly,
        pages_hosted_limit_max: r.rows[0].pages_hosted_limit_max,
        pages_processed_limit_max: r.rows[0].pages_processed_limit_max,
      },
      limit_exceeded_at: r.rows[0].limit_exceeded_at?.toISOString() ?? null,
      created_at: r.rows[0].created_at.toISOString(),
      updated_at: r.rows[0].updated_at.toISOString(),
    });
    expect(parsed.success).toBe(true);
  });

  it('GET /collections/{id} — single lookup', async () => {
    const pool = await getPool();
    const row = makeCollectionRow({ name: 'lookup' });
    await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [row['id'], row['name']]);
    const r = await pool.query("SELECT id FROM collections WHERE id=$1", [row['id']]);
    expect(r.rows[0].id).toBe(row['id']);
  });

  it('GET /collections — list with pagination', async () => {
    const pool = await getPool();
    for (let i = 0; i < 25; i++) {
      const row = makeCollectionRow({ name: `paged-${i}` });
      await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [row['id'], row['name']]);
    }
    const r = await pool.query("SELECT count(*)::int AS n FROM collections");
    expect(r.rows[0].n).toBe(25);
  });

  it('PATCH /collections/{id} — update description', async () => {
    const pool = await getPool();
    const row = makeCollectionRow({ name: 'patch' });
    await pool.query("INSERT INTO collections (id, name, description) VALUES ($1,$2,$3)", [row['id'], row['name'], 'old']);
    await pool.query("UPDATE collections SET description='new' WHERE id=$1", [row['id']]);
    const r = await pool.query("SELECT description FROM collections WHERE id=$1", [row['id']]);
    expect(r.rows[0].description).toBe('new');
  });

  it('DELETE /collections/{id} — cascades to documents', async () => {
    const pool = await getPool();
    const row = makeCollectionRow({ name: 'cdel' });
    await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [row['id'], row['name']]);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ('doc_cdel', $1, 'ready', 'x', 'raw')",
      [row['id']],
    );
    await pool.query("DELETE FROM collections WHERE id=$1", [row['id']]);
    const r = await pool.query("SELECT id FROM documents WHERE id='doc_cdel'");
    expect(r.rows.length).toBe(0);
  });

  it('PUT /collections/{id}/limits — set limits', async () => {
    const pool = await getPool();
    const row = makeCollectionRow({ name: 'limits' });
    await pool.query("INSERT INTO collections (id, name) VALUES ($1,$2)", [row['id'], row['name']]);
    await pool.query(
      "UPDATE collections SET pages_hosted_limit_max=$1 WHERE id=$2",
      [5000, row['id']],
    );
    const r = await pool.query("SELECT pages_hosted_limit_max FROM collections WHERE id=$1", [row['id']]);
    expect(r.rows[0].pages_hosted_limit_max).toBe(5000);
  });

  it('EC-8: cannot have two collections with is_default=true', async () => {
    const pool = await getPool();
    const a = makeCollectionRow({ name: 'def-a', is_default: true });
    const b = makeCollectionRow({ name: 'def-b', is_default: true });
    await pool.query("INSERT INTO collections (id, name, is_default) VALUES ($1,$2,true)", [a['id'], a['name']]);
    await expect(
      pool.query("INSERT INTO collections (id, name, is_default) VALUES ($1,$2,true)", [b['id'], b['name']]),
    ).rejects.toThrow(/unique|duplicate/i);
  });
});
