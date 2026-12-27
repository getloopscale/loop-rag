/** What a collector reads, with the real queue and database (#425). */
import type { Pool } from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createServiceMetrics, serveMetrics, type ServiceMetrics } from '../../src/server/metrics/service-metrics.js';
import { ensureQueues, JOB_NAMES } from '../../src/server/queue/queue.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

/** Every sample of a text in the Prometheus format, by its name and labels. */
const samples = (text: string): Map<string, number> =>
  new Map(
    text.split('\n').filter((line) => line !== '' && !line.startsWith('#')).map((line) => {
      const space = line.lastIndexOf(' ');
      return [line.slice(0, space), Number(line.slice(space + 1))];
    }),
  );

describeIntegration('the metrics of the service', () => {
  setupCleanDb({ beforeEach, afterAll });
  const warn = vi.fn();
  let pool: Pool;
  let boss: PgBoss;

  const readOnce = async (options: { workspaces?: boolean } = {}): Promise<Map<string, number>> =>
    samples(await createServiceMetrics({ pool, warn, ...options }).read());

  beforeAll(async () => {
    boss = new PgBoss({ connectionString: requireDbUrl() });
    boss.on('error', () => undefined);
    await boss.start();
    await ensureQueues(boss);
  });
  beforeEach(async () => {
    pool = await getPool();
    await pool.query('DELETE FROM pgboss.job WHERE name = $1', [JOB_NAMES.INGEST_DOCUMENT]);
  });
  afterAll(async () => {
    await (await getPool()).query('DELETE FROM pgboss.job WHERE name = $1', [JOB_NAMES.INGEST_DOCUMENT]);
    await boss.stop({ graceful: false, wait: true });
  });

  it('publishes the size of a queue and the age of its oldest job, and both change with the jobs', async () => {
    const waiting = `looprag_queue_jobs_waiting{queue="${JOB_NAMES.INGEST_DOCUMENT}"}`;
    const age = `looprag_queue_oldest_job_age_seconds{queue="${JOB_NAMES.INGEST_DOCUMENT}"}`;
    const empty = await readOnce();
    expect([empty.get(waiting), empty.get(age)]).toEqual([0, 0]);

    const id = await boss.send(JOB_NAMES.INGEST_DOCUMENT, {});
    await boss.send(JOB_NAMES.INGEST_DOCUMENT, {});
    await pool.query(`UPDATE pgboss.job SET created_on = now() - interval '90 seconds' WHERE id = $1`, [id]);
    const behind = await readOnce();
    expect(behind.get(waiting)).toBe(2);
    expect(behind.get(age)).toBeGreaterThanOrEqual(90);
    expect(behind.get(age)).toBeLessThan(120);
    expect(behind.get('looprag_database_up')).toBe(1);

    await boss.fetch(JOB_NAMES.INGEST_DOCUMENT, { batchSize: 2 });
    expect((await readOnce()).get(waiting)).toBe(0);
  });

  it('names no more than ten workspaces, the heaviest, whatever their number', async () => {
    await pool.query(
      `INSERT INTO workspace_usage (workspace_id, documents, stored_bytes) SELECT 'ws_' || g, g, g * 100 FROM generate_series(1, 500) g`,
    );
    const metrics = await readOnce({ workspaces: true });
    const named = [...metrics.keys()].filter((name) => name.includes('workspace_id='));
    expect(named).toHaveLength(20);
    expect(metrics.get('looprag_heaviest_workspaces_documents{workspace_id="ws_500"}')).toBe(500);
    expect(metrics.get('looprag_heaviest_workspaces_stored_bytes{workspace_id="ws_491"}')).toBe(49_100);

    expect([...(await readOnce()).keys()].filter((name) => name.includes('workspace_id='))).toEqual([]);
  });

  it('measures the requests by route, with the same series for any workspace, id or path', async () => {
    const metrics: ServiceMetrics = createServiceMetrics({ warn });
    const visit = async (workspace: string, n: number): Promise<void> => {
      await seedWorkspaceCollection(workspace, `col_${workspace}`);
      const call = await createWorkspaceClient(workspace, { metrics });
      expect((await call('GET', `/v1/collections/col_${workspace}`)).status).toBe(200);
      expect((await call('GET', `/v1/collections/missing_${n}`)).status).toBe(404);
      expect((await call('GET', `/v1/nothing/${n}`)).status).toBe(404);
    };
    await visit('ws_one', 1);
    const first = [...samples(await metrics.read()).keys()].filter((name) => name.startsWith('looprag_http'));
    for (let n = 2; n <= 5; n++) await visit(`ws_${n}`, n);
    const after = samples(await metrics.read());

    expect([...after.keys()].filter((name) => name.startsWith('looprag_http'))).toEqual(first);
    const route = 'method="GET",route="/v1/collections/:id",status="2xx"';
    expect(after.get(`looprag_http_request_duration_seconds_count{${route}}`)).toBe(5);
    // What a p95 is computed from.
    expect(after.get(`looprag_http_request_duration_seconds_bucket{le="+Inf",${route}}`)).toBe(5);
    expect(first.filter((name) => name.includes('_bucket') && name.includes(route)).length).toBeGreaterThan(10);
  });

  it('is served over HTTP, and says so when the database does not answer', async () => {
    const down = { query: () => Promise.reject(new Error('no database')) } as unknown as Pool;
    const metrics = createServiceMetrics({ pool: down, warn });
    let server: { stop: () => void } | undefined;
    try {
      const port = await new Promise<number>((resolve) => {
        server = serveMetrics(metrics, { port: 0, warn, onListening: resolve });
      });
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
      expect(samples(await res.text()).get('looprag_database_up')).toBe(0);
      expect((await fetch(`http://127.0.0.1:${port}/v1/usage`)).status).toBe(404);
    } finally {
      server?.stop();
    }
  });
});
