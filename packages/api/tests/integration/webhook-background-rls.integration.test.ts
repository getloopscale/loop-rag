/**
 * #243: tenant-spanning webhook work has to run as `rag_worker`.
 *
 * The orphan reconciler and the delivery consumer serve every workspace at once. In the API
 * process they were handed the workspace-scoped pool, which refuses any statement outside a
 * request scope, so every reconcile tick threw and orphaned deliveries were never recovered.
 * They now run in the worker, on its raw pool, connected as a member of `rag_worker`.
 *
 * Every other integration file connects as a superuser, which row level security never
 * binds, so it could not tell the two apart. This file builds a throwaway database migrated
 * the way a deployment is (roles first, so the cross-workspace policies exist), and measures
 * through a NOSUPERUSER NOBYPASSRLS login that only holds `rag_worker` membership.
 */
import { tenantScopedPool, WorkspaceScopeError } from 'looprag-core/tenant-isolation';
import pg from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { runMigrate } from '../../src/migrate.js';
import { createServiceMetrics } from '../../src/server/metrics/service-metrics.js';
import { sweepOriginals } from '../../src/server/originals/originals.js';
import { JOB_NAMES } from '../../src/server/queue/queue.js';
import { purgeExpiredTrash } from '../../src/server/queue/trash-purge.js';
import { indexLargeWorkspaces } from '../../src/server/queue/vector-index.js';
import { createPostgresWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store-pg.js';
import { runReconcileOnce } from '../../src/server/webhooks/webhook-reconciler.js';

import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const LOGIN = 'rag_worker_webhook_test';
const PASSWORD = 'webhook-rls-test';
const WORKSPACES = ['ws-webhook-a', 'ws-webhook-b'] as const;
const SILENT = { info: () => undefined, warn: () => undefined, error: () => undefined };

let admin: pg.Client;
let database: string;
let createdWorkerRole = false;
let workerPool: pg.Pool;
let scopedPool: pg.Pool;
let queue: PgBoss;

function uriFor(db: string, credentials?: { user: string; password: string }): string {
  const url = new URL(requireDbUrl());
  url.pathname = `/${db}`;
  if (credentials !== undefined) {
    url.username = credentials.user;
    url.password = credentials.password;
  }
  return url.toString();
}

// `Pool.end()` resolves once its clients are asked to close, not once their sessions are gone, and
// pg-boss closes its pool the same way. A `DROP DATABASE ... WITH (FORCE)` sent right after
// terminates the sessions still open, and the client that receives that 57P01 has no listener
// left: an uncaught exception that fails the run although every test passed (integration run
// 48853743265, twice). Waiting until the server reports no session on the database lets each
// client finish its own close first; FORCE stays as the backstop.
async function waitForSessionsToClose(db: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await admin.query<{ open: number }>(
      'SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [db],
    );
    if (rows[0]?.open === 0 || Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describeIntegration('webhook background work under row level security (#243)', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: requireDbUrl() });
    await admin.connect();

    // Roles are cluster-wide. Reuse a `rag_worker` that already exists (a dev database
    // provisioned by dev/postgres-roles.sql) and drop only what this file created.
    const existing = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker'`);
    if (existing.rowCount === 0) {
      await admin.query('CREATE ROLE rag_worker NOLOGIN NOSUPERUSER NOBYPASSRLS');
      createdWorkerRole = true;
    }
    await admin.query(`DROP ROLE IF EXISTS ${LOGIN}`);
    await admin.query(
      `CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}' NOSUPERUSER NOBYPASSRLS IN ROLE rag_worker`,
    );

    database = `rag_webhook_rls_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT ON DATABASE ${database} TO ${LOGIN}`);
    // rag_worker exists before the first migrate, so the run creates its policies and grants.
    await runMigrate({ LOOPRAG_MIGRATE_PG_URI: uriFor(database) }, [], SILENT);

    // Seed as the owner: one endpoint and one orphaned delivery in each workspace, created
    // long enough ago to count as orphans.
    const owner = new pg.Client({ connectionString: uriFor(database) });
    await owner.connect();
    try {
      for (const ws of WORKSPACES) {
        await owner.query(`INSERT INTO workspaces (id, name) VALUES ($1, $1)`, [ws]);
        await owner.query(
          `INSERT INTO webhook_endpoints (id, workspace_id, name, url, secret, active)
           VALUES ($1, $2, $1, 'https://example.com/hook', 'whsec_test', true)`,
          [`ep-${ws}`, ws],
        );
        await owner.query(
          `INSERT INTO webhook_deliveries (id, endpoint_id, event_type, payload, created_at)
           VALUES ($1, $2, 'collection.created', '{}'::jsonb, now() - interval '10 minutes')`,
          [`wd-${ws}`, `ep-${ws}`],
        );
      }
    } finally {
      await owner.end();
    }

    const workerUri = uriFor(database, { user: LOGIN, password: PASSWORD });
    workerPool = new pg.Pool({ connectionString: workerUri, max: 4 });
    scopedPool = tenantScopedPool(new pg.Pool({ connectionString: workerUri, max: 4 }));
    queue = new PgBoss({ connectionString: workerUri, application_name: 'looprag-api-test' });
    queue.on('error', () => undefined);
    await queue.start();
  }, 120_000);

  afterAll(async () => {
    await queue?.stop({ graceful: false, wait: true }).catch(() => undefined);
    await workerPool?.end();
    await scopedPool?.end();
    if (database !== undefined) {
      await waitForSessionsToClose(database);
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    }
    await admin.query(`DROP ROLE IF EXISTS ${LOGIN}`);
    if (createdWorkerRole) await admin.query('DROP ROLE IF EXISTS rag_worker');
    await admin.end();
  });

  it('the login is bound by row level security (guards against a vacuous suite)', async () => {
    const { rows } = await workerPool.query<{ bypass: boolean; superuser: boolean }>(
      `SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ bypass: false, superuser: false });
  });

  it('on the workspace-scoped pool the API held, a reconcile tick fails before reaching Postgres', async () => {
    const repo = createPostgresWebhookEndpointsRepository(scopedPool);

    await expect(
      runReconcileOnce({ repo, queue, batchLimit: 10, orphanAgeMs: 60_000, logger: SILENT }),
    ).rejects.toBeInstanceOf(WorkspaceScopeError);
  });

  it('as rag_worker on the raw pool, one tick recovers the orphans of every workspace', async () => {
    const repo = createPostgresWebhookEndpointsRepository(workerPool);
    await queue.createQueue(JOB_NAMES.WEBHOOK_DELIVERY);

    const result = await runReconcileOnce({ repo, queue, batchLimit: 10, orphanAgeMs: 60_000, logger: SILENT });

    expect(result).toEqual({ claimed: 2, reEnqueued: 2 });
    const { rows } = await workerPool.query<{ id: string }>(
      `SELECT id FROM webhook_deliveries WHERE enqueued_at IS NOT NULL ORDER BY id`,
    );
    expect(rows.map((r) => r.id)).toEqual(WORKSPACES.map((ws) => `wd-${ws}`));
  });

  it('as rag_worker, the delivery consumer resolves an endpoint of any workspace', async () => {
    const repo = createPostgresWebhookEndpointsRepository(workerPool);

    for (const ws of WORKSPACES) {
      const endpoint = await repo.getInternalById(`ep-${ws}`);
      expect(endpoint?.workspace_id).toBe(ws);
    }
  });

  it('as rag_worker, the expired trash of every workspace is removed', async () => {
    const owner = new pg.Client({ connectionString: uriFor(database) });
    await owner.connect();
    try {
      for (const ws of WORKSPACES) {
        await owner.query(
          `INSERT INTO collections (id, workspace_id, name, deleted_at) VALUES ($1, $2, $1, now() - interval '31 days')`,
          [`col-${ws}`, ws],
        );
        await owner.query(
          `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, deleted_at)
           VALUES ($1, $2, $3, 'ready', $1, 'wiki', now() - interval '31 days')`,
          [`doc-${ws}`, ws, `col-${ws}`],
        );
        await owner.query(
          `INSERT INTO document_contents (workspace_id, document_id, version, content) VALUES ($1, $2, 1, 'text')`,
          [ws, `doc-${ws}`],
        );
      }
      expect(await purgeExpiredTrash(workerPool)).toBe(4);
      const { rows } = await owner.query<{ left: number }>(
        `SELECT (SELECT count(*) FROM collections)::int + (SELECT count(*) FROM documents)::int
              + (SELECT count(*) FROM document_contents)::int AS left`,
      );
      expect(rows[0]?.left).toBe(0);
    } finally {
      await owner.end();
    }
  });

  it('as rag_worker, the passages of every large workspace go to the vector index', async () => {
    const owner = new pg.Client({ connectionString: uriFor(database) });
    await owner.connect();
    try {
      for (const ws of WORKSPACES) {
        await owner.query(`INSERT INTO collections (id, workspace_id, name) VALUES ($1, $2, $1)`, [`large-${ws}`, ws]);
        await owner.query(
          `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type)
           VALUES ($1, $2, $1, 'ready', $1, 'raw')`,
          [`large-${ws}`, ws],
        );
        await owner.query(
          `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
           SELECT $1 || g, $1, $1, $2, g, 'text' FROM generate_series(1, 3) g`,
          [`large-${ws}`, ws],
        );
        await owner.query(
          `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
           SELECT $1 || g, $1 || g, 'p', 'm', 1536, array_fill(g::real, ARRAY[1536])::vector FROM generate_series(1, 3) g`,
          [`large-${ws}`],
        );
      }
      expect(await indexLargeWorkspaces(workerPool, { above: 2 })).toBe(6);
    } finally {
      await owner.end();
    }
  });

  it('as rag_worker, the files no document has are removed in every workspace', async () => {
    const owner = new pg.Client({ connectionString: uriFor(database) });
    await owner.connect();
    try {
      for (const ws of WORKSPACES) {
        await owner.query(
          `INSERT INTO original_files (workspace_id, id, name, mime, size_bytes, sha256, attached_at)
           VALUES ($1, 'orig', 'a.txt', 'text/plain', 1, 'hash', now())`,
          [ws],
        );
      }
      const removed: string[] = [];
      const storage = { remove: (key: string) => Promise.resolve(void removed.push(key)) };
      expect(await sweepOriginals(workerPool, storage)).toBe(2);
      expect(removed.sort()).toEqual(WORKSPACES.map((ws) => `${ws}/orig`));
    } finally {
      await owner.end();
    }
  });

  it('as rag_worker, the metrics read the queues and the use of every workspace', async () => {
    const owner = new pg.Client({ connectionString: uriFor(database) });
    await owner.connect();
    try {
      await owner.query(`INSERT INTO workspace_usage (workspace_id, documents) VALUES ('ws-heavy-a', 900), ('ws-heavy-b', 800)`);
      const text = await createServiceMetrics({ pool: workerPool, workspaces: true, warn: () => undefined }).read();
      expect(text).toContain('looprag_database_up 1');
      for (const [ws, documents] of [['ws-heavy-a', 900], ['ws-heavy-b', 800]] as const) {
        expect(text).toContain(`looprag_heaviest_workspaces_documents{workspace_id="${ws}"} ${documents}`);
      }
    } finally {
      await owner.end();
    }
  });
});
