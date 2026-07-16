/**
 * Integration test — issue #118. Proves against a REAL pg-boss (v10) that after
 * `ensureQueues`, every application queue EXISTS (`getQueue` returns it) and a
 * producer `boss.send(ingest_document, ...)` succeeds — the exact producer path
 * that surfaced as HTTP 500 on POST /v1/documents/raw in fresh environments
 * where the ingest queue was never `createQueue`'d. The unit test mocks pg-boss;
 * this exercises the real Boss so the fix is proven end-to-end at the queue layer.
 *
 * We deliberately do NOT assert that a send to an UN-created queue throws: that
 * failure mode is pg-boss-config / partitioning dependent (it does not reproduce
 * deterministically across environments), and a flaky assertion is a bug. The
 * deterministic, environment-independent contract is the POSITIVE one: after
 * ensureQueues the queues exist and the send lands.
 *
 * Skips when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { INGEST_SEND_OPTIONS, JOB_NAMES, ensureQueues } from '../../src/server/queue/queue.js';

import { describeIntegration, requireDbUrl } from './_helpers/env.js';

describeIntegration('ensureQueues — real pg-boss createQueue-before-send (issue #118)', () => {
  let boss: PgBoss;

  beforeAll(async () => {
    boss = new PgBoss({ connectionString: requireDbUrl(), application_name: 'looprag-api-test' });
    await boss.start();
  });

  afterAll(async () => {
    await boss.stop({ graceful: false }).catch(() => undefined);
  });

  it('ensureQueues creates ingest_document + connector_sync so a producer send lands', async () => {
    // Arrange: force a fresh state — remove the ingest queue if it exists.
    await boss.deleteQueue(JOB_NAMES.INGEST_DOCUMENT).catch(() => undefined);

    // Act: ensureQueues (idempotently) creates every application queue.
    await ensureQueues(boss);

    // Assert 1: the two queues the DP9 hotfix was missing now EXIST.
    expect(await boss.getQueue(JOB_NAMES.INGEST_DOCUMENT)).not.toBeNull();
    expect(await boss.getQueue(JOB_NAMES.CONNECTOR_SYNC)).not.toBeNull();

    // Assert 2: the producer path that 500'd before the fix now lands a job.
    const jobId = await boss.send(
      JOB_NAMES.INGEST_DOCUMENT,
      { doc_id: 'doc_x', workspace_id: 'default' },
      INGEST_SEND_OPTIONS,
    );
    expect(jobId).toBeTruthy();

    // Assert 3: ensureQueues is idempotent — a second call does not throw.
    await expect(ensureQueues(boss)).resolves.toBeUndefined();
  });
});
