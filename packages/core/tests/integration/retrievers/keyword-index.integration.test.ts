/**
 * The word search reads the passages that have the words, and not every passage of the workspace.
 *
 * It runs as the two roles of a real deployment: the owner of the tables is not a superuser, and the
 * one that asks is bound by row level security. As a superuser the database plans another query.
 */
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { createKeywordRetriever } from '../../../src/domain/retrievers/index.js';
import { migrateSchema, reconcileRoleGrants } from '../../../src/infrastructure/db/migrator.js';
import { tenantScopedPool, withWorkspaceScope } from '../../../src/infrastructure/db/tenant-isolation.js';
import { describeIntegration, requireDbUrl } from '../_helpers/env.js';

const DATABASE = 'looprag_words_of_a_workspace';
const OWNER = 'looprag_words_owner';
const PASSWORD = 'words-test';
const PASSAGES = 3_000;
/** The seventh passage of a workspace is the one with the giraffe. */
const giraffeOf = (workspace: string): string => `chk_${workspace.replace('-', '')}${'7'.padStart(21, '0')}`;

const documentOf = (workspace: string): string => `doc_${workspace.replace('-', '').padEnd(24, '0')}`;
const collectionOf = (workspace: string): string => `col_${workspace.replace('-', '').padEnd(24, '0')}`;

const uriOf = (role: string | null, database: string): string => {
  const url = new URL(requireDbUrl());
  if (role !== null) [url.username, url.password] = [role, PASSWORD];
  url.pathname = `/${database}`;
  return url.toString();
};

let admin: pg.Client;
let superuser: pg.Client;
let requests: pg.Pool;

const search = (workspace: string, query: string): Promise<string[]> =>
  withWorkspaceScope(workspace, async () => {
    const found = await createKeywordRetriever({ pool: requests, everyWord: true }).retrieve(
      RetrieveParamsSchema.parse({ query, top_k: 10, strategy: 'keyword', workspaceId: workspace }),
    );
    return found.map((passage) => passage.id);
  });

/** Rows of `chunks` read so far, by any index or by none. */
async function rowsRead(): Promise<number> {
  await superuser.query('SELECT pg_stat_clear_snapshot()');
  const { rows } = await superuser.query<{ read: string }>(
    `SELECT seq_tup_read + coalesce(idx_tup_fetch, 0) AS read FROM pg_stat_user_tables WHERE relname = 'chunks'`,
  );
  return Number(rows[0]?.read);
}

describeIntegration('the words of a workspace', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: requireDbUrl() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    for (const role of [OWNER, 'rag_app']) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.query(`CREATE ROLE ${OWNER} LOGIN PASSWORD '${PASSWORD}' NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE ROLE rag_app LOGIN PASSWORD '${PASSWORD}' NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE DATABASE ${DATABASE} OWNER ${OWNER}`);
    superuser = new pg.Client({ connectionString: uriOf(null, DATABASE) });
    await superuser.connect();
    await superuser.query('CREATE EXTENSION vector');

    const owner = new pg.Client({ connectionString: uriOf(OWNER, DATABASE) });
    await owner.connect();
    await migrateSchema(owner);
    await reconcileRoleGrants(owner, { schemas: ['public'] });
    await owner.end();

    for (const workspace of ['ws-a', 'ws-b']) {
      await superuser.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [workspace]);
      await superuser.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [collectionOf(workspace), workspace]);
      await superuser.query(
        `INSERT INTO documents (id, collection_id, workspace_id, status, name, source_type)
         VALUES ($1, $2, $3, 'ready', 'doc', 'raw')`,
        [documentOf(workspace), collectionOf(workspace), workspace],
      );
      await superuser.query(
        `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
         SELECT 'chk_' || replace($1, '-', '') || lpad(n::text, 21, '0'), $2, $3, $1, n,
                CASE WHEN n = 7 THEN 'the invoice of the giraffe' ELSE 'invoice number ' || n END
           FROM generate_series(1, ${String(PASSAGES)}) AS n`,
        [workspace, documentOf(workspace), collectionOf(workspace)],
      );
    }
    await superuser.query('VACUUM ANALYZE chunks');
    requests = tenantScopedPool(new pg.Pool({ connectionString: uriOf('rag_app', DATABASE), max: 1 }));
  }, 120_000);

  afterAll(async () => {
    await requests.end();
    await superuser.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    for (const role of [OWNER, 'rag_app']) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('reads the passages that have the words, and not the others of the workspace', async () => {
    const before = await rowsRead();

    expect(await search('ws-a', 'giraffe')).toEqual([giraffeOf('ws-a')]);

    // The connection of the search has to send its counters before they can be read.
    await withWorkspaceScope('ws-a', () => requests.query('SELECT pg_stat_force_next_flush()'));
    const read = await rowsRead() - before;
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(PASSAGES / 10);
  });

  it('finds nothing of another workspace, even when the query names it', async () => {
    const asked = (workspace: string): Promise<pg.QueryResult> =>
      withWorkspaceScope('ws-a', () =>
        requests.query("SELECT id FROM looprag_passages_with('giraff', $1)", [workspace]));
    expect((await asked('ws-a')).rows).toEqual([{ id: giraffeOf('ws-a') }]);
    expect((await asked('ws-b')).rows).toEqual([]);
  });

  it('finds nothing in a session without a workspace', async () => {
    const bare = new pg.Client({ connectionString: uriOf('rag_app', DATABASE) });
    await bare.connect();
    try {
      const { rows } = await bare.query("SELECT id FROM looprag_passages_with('giraff', 'ws-a')");
      expect(rows).toEqual([]);
    } finally {
      await bare.end();
    }
  });

  it('follows a document that the service renames', async () => {
    await withWorkspaceScope('ws-a', () =>
      requests.query("UPDATE documents SET name = 'zebra.txt' WHERE id = $1", [documentOf('ws-a')]));
    expect(await search('ws-a', 'giraffe zebra')).toEqual([giraffeOf('ws-a')]);
    expect(await search('ws-b', 'giraffe zebra')).toEqual([]);
  });

  it('cannot be called by a role that is not of the service', async () => {
    const { rows } = await superuser.query<{ allowed: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                       WHERE p.proname = 'looprag_passages_with' AND a.grantee = 0) AS allowed`,
    );
    expect(rows[0]?.allowed).toBe(false);
  });
});
