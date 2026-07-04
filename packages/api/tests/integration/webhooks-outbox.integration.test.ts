/**
 * r6-api-webhook-outbox — integration tests against real Postgres + pg-boss.
 *
 * Proves the H1 crash window is closed:
 *  - T0.1 singletonkey: pg-boss v10 dedups two same-key sends to one active job.
 *  - T2.1 skip-locked: claimOrphanedDeliveries skips a row another tx locked.
 *  - T6.1 crash-window: an orphan (recordDelivery succeeded, send never landed)
 *    is recovered by the reconciler (re-enqueued + enqueued_at stamped).
 *
 * Requires: LOOPKNOWLEDGE_PG_URI (real pgvector + pg-boss).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';

import {
  JOB_NAMES,
  WEBHOOK_DELIVERY_DLQ_QUEUE_NAME,
  WEBHOOK_DELIVERY_SINGLETON_SECONDS,
  resolveQueue,
} from '../../src/server/queue/queue.js';
import { createPostgresWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store-pg.js';
import { runReconcileOnce } from '../../src/server/webhooks/webhook-reconciler.js';

import { getPool, seedDefaultWorkspace } from './_helpers/db.js';
// Shared gate (issue #73): use the fail-loud guard from env.js, not an inline skip.
import { describeIntegration } from './_helpers/env.js';

const SILENT = { warn: () => {}, info: () => {} };

describeIntegration('webhook outbox reconciler (r6) — real Postgres + pg-boss', () => {
  beforeEach(async () => {
    const pool = await getPool();
    // CASCADE clears webhook_deliveries (FK ON DELETE CASCADE on endpoint_id).
    await pool.query('TRUNCATE TABLE webhook_endpoints CASCADE');
    // members-pg may have truncated workspaces; re-establish 'default' for the
    // endpoint workspace_id FK.
    await seedDefaultWorkspace();
  });

  afterEach(async () => {
    const pool = await getPool();
    await pool.query('TRUNCATE TABLE webhook_endpoints CASCADE');
  });

  it('singletonkey_dedups_active_sends — two same-key sends produce one active job (T0.1)', async () => {
    const queue = resolveQueue({ env: process.env, warn: () => {} });
    expect(queue).toBeDefined();
    if (queue === undefined) return;
    await queue.start();
    try {
      await queue.createQueue(JOB_NAMES.WEBHOOK_DELIVERY);
      const key = `wd_singleton_${process.hrtime.bigint()}`;
      // pg-boss v10 dedups same-key sends ONLY within a singletonSeconds window
      // (a plain singletonKey does NOT dedup — ADR D2).
      const opts = { singletonKey: key, singletonSeconds: WEBHOOK_DELIVERY_SINGLETON_SECONDS };
      const j1 = await queue.send(JOB_NAMES.WEBHOOK_DELIVERY, { x: 1 }, opts);
      const j2 = await queue.send(JOB_NAMES.WEBHOOK_DELIVERY, { x: 1 }, opts);
      expect(j1).not.toBeNull(); // first creates a job
      expect(j2).toBeNull(); // second deduped within the window — no second active job
    } finally {
      await queue.stop();
    }
  });

  it('claim_skips_locked_rows — a row locked by another tx is skipped (T2.1, deterministic)', async () => {
    const pool = await getPool();
    const repo = createPostgresWebhookEndpointsRepository(pool);
    const ep = await repo.create('default', { name: 'r6-skiplock', url: 'https://example.com/wh' });
    const a = await repo.recordDelivery({ endpoint_id: ep.id, event_type: 'collection.created', payload: { n: 'a' } });
    const b = await repo.recordDelivery({ endpoint_id: ep.id, event_type: 'collection.created', payload: { n: 'b' } });

    const future = new Date(Date.now() + 60_000); // both rows qualify (created in the past)
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Lock row `a` with FOR UPDATE inside an open tx.
      await client.query('SELECT id FROM webhook_deliveries WHERE id = $1 FOR UPDATE', [a.id]);

      // A concurrent claim (separate connection) must SKIP the locked row `a`
      // and still return the unlocked row `b`.
      const claimed = await repo.claimOrphanedDeliveries({ limit: 10, olderThan: future });
      const ids = claimed.map((c) => c.id);
      expect(ids).toContain(b.id); // unlocked row claimed
      expect(ids).not.toContain(a.id); // locked row skipped
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('crash_window_orphan_is_recovered_by_reconciler — re-enqueued + enqueued_at stamped (T6.1)', async () => {
    const pool = await getPool();
    const repo = createPostgresWebhookEndpointsRepository(pool);
    const ep = await repo.create('default', { name: 'r6-crash', url: 'https://example.com/wh' });
    // Simulate the H1 crash: recordDelivery succeeded, queue.send never ran →
    // the row is an orphan (delivered_at/failed_at/enqueued_at all NULL).
    const { id } = await repo.recordDelivery({
      endpoint_id: ep.id,
      event_type: 'collection.created',
      payload: { document_id: 'doc_crash', collection: 'c1', occurred_at: new Date().toISOString() },
    });

    const before = await pool.query<{ enqueued_at: Date | null }>(
      'SELECT enqueued_at FROM webhook_deliveries WHERE id = $1',
      [id],
    );
    expect(before.rows[0]?.enqueued_at).toBeNull(); // orphan confirmed

    const queue = resolveQueue({ env: process.env, warn: () => {} });
    expect(queue).toBeDefined();
    if (queue === undefined) return;
    await queue.start();
    try {
      // The reconciler sends with deadLetter=DLQ; the target queue MUST exist
      // (mirrors server.ts boot) or the send throws.
      await queue.createQueue(JOB_NAMES.WEBHOOK_DELIVERY);
      await queue.createQueue(WEBHOOK_DELIVERY_DLQ_QUEUE_NAME);

      // orphanAgeMs=0 so the just-created row qualifies immediately.
      const result = await runReconcileOnce({
        repo,
        queue,
        batchLimit: 100,
        orphanAgeMs: 0,
        logger: SILENT,
      });

      expect(result.reEnqueued).toBeGreaterThanOrEqual(1); // runtime-metric proof

      const after = await pool.query<{ enqueued_at: Date | null }>(
        'SELECT enqueued_at FROM webhook_deliveries WHERE id = $1',
        [id],
      );
      expect(after.rows[0]?.enqueued_at).not.toBeNull(); // stamped → no longer an orphan

      // A second reconcile pass must NOT re-claim it (no longer orphan).
      const second = await runReconcileOnce({
        repo,
        queue,
        batchLimit: 100,
        orphanAgeMs: 0,
        logger: SILENT,
      });
      expect(second.claimed).toBe(0);
    } finally {
      await queue.stop();
    }
  });
});
