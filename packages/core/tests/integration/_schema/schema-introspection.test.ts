import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

describeIntegration('schema introspection', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('has the core RAG-engine tables (R0.2 + R4.1.3 document_checkpoints + collection_quotas)', async () => {
    const pool = await getPool();
    const r = await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    );
    const names = r.rows.map((row) => row.tablename);
    // arrayContaining (not toEqual) so the assertion stays correct as later milestones
    // add tables (auth: workspaces/users/api_keys/workspace_users/admin_bootstrap;
    // elements; cache_entries; query_events). The intent is "the core RAG schema is
    // present", not "ONLY these 8 tables exist" — the exact-match form was stale.
    expect(names).toEqual(
      expect.arrayContaining([
        'chunks',
        'collection_quotas',
        'collections',
        'document_checkpoints',
        'documents',
        'embeddings',
        'webhook_deliveries',
        'webhook_endpoints',
      ]),
    );
  });

  it('chunks.content_type column exists — text NOT NULL DEFAULT text (ROADMAP-v2 M0)', async () => {
    const pool = await getPool();
    const r = await pool.query<{
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name='chunks' AND column_name='content_type'`,
    );
    expect(r.rows.length).toBe(1);
    expect(r.rows[0]?.data_type).toBe('text');
    expect(r.rows[0]?.is_nullable).toBe('NO');
    // Postgres renders the default as `'text'::text`
    expect(r.rows[0]?.column_default).toContain("'text'");
  });

  it('embeddings.vector column has 1536 dimensions', async () => {
    const pool = await getPool();
    const r = await pool.query<{ atttypmod: number }>(
      "SELECT a.atttypmod FROM pg_attribute a JOIN pg_class c ON a.attrelid=c.oid WHERE c.relname='embeddings' AND a.attname='vector'",
    );
    // pgvector encodes dimension in atttypmod
    expect(r.rows[0]?.atttypmod).toBe(1536);
  });

  it('HNSW index exists on passage_vectors.vector', async () => {
    const pool = await getPool();
    const r = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='passage_vectors_nearest'",
    );
    expect(r.rows.length).toBe(1);
  });

  it('unique partial index on collections.is_default=true', async () => {
    const pool = await getPool();
    const r = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='collections_one_default'",
    );
    expect(r.rows.length).toBe(1);
  });

  it('CHECK constraint enforces source_type=url requires source_uri', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO collections (id, name) VALUES ('col_check1', 'check-src')");
    await expect(
      pool.query(
        "INSERT INTO documents (id, collection_id, status, name, source_type, source_uri) VALUES ('doc_bad', 'col_check1', 'pending', 'x', 'url', NULL)",
      ),
    ).rejects.toThrow(/check/i);
    await pool.query("DELETE FROM collections WHERE id='col_check1'");
  });

  it('FK CASCADE: delete collection removes its documents and chunks', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO collections (id, name) VALUES ('col_casc', 'cascade-test')");
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ('doc_casc', 'col_casc', 'ready', 'x', 'raw')",
    );
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ('chk_casc', 'doc_casc', 'col_casc', 0, 'hi')",
    );
    await pool.query("DELETE FROM collections WHERE id='col_casc'");
    const docs = await pool.query("SELECT id FROM documents WHERE collection_id='col_casc'");
    const chunks = await pool.query("SELECT id FROM chunks WHERE document_id='doc_casc'");
    expect(docs.rows.length).toBe(0);
    expect(chunks.rows.length).toBe(0);
  });
});
