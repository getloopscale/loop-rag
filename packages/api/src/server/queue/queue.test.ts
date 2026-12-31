/**
 * Unit tests for resolveQueue + JOB_NAMES — mirror of `resolvePool` tests
 * in `packages/api/src/server.test.ts` (same DIP shape; same warn-on-empty
 * contract). The `buildQueue` slot is the test seam — no real pg-boss
 * connection is opened.
 */
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import {
  JOB_NAMES,
  WEBHOOK_DELIVERY_DLQ_QUEUE_NAME,
  WEBHOOK_DELIVERY_SEND_OPTIONS,
  ensureQueues,
  resolveQueue,
} from './queue.js';

describe('resolveQueue (lib/queue.ts env→Boss)', () => {
  it('returns undefined AND warns when LOOPRAG_PG_URI is absent', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildQueue = vi.fn<(config: PgBoss.ConstructorOptions) => PgBoss>();

    const result = resolveQueue({ env: {}, warn, buildQueue });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/LOOPRAG_PG_URI not set/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/queue/);
    expect(buildQueue).not.toHaveBeenCalled();
  });

  it('builds a Boss with connectionString when LOOPRAG_PG_URI is set', () => {
    const warn = vi.fn<(msg: string) => void>();
    const fakeBoss = { __marker: 'fake-boss', on: vi.fn() } as unknown as PgBoss;
    const buildQueue = vi.fn<(config: PgBoss.ConstructorOptions) => PgBoss>(
      () => fakeBoss,
    );

    const result = resolveQueue({
      env: { LOOPRAG_PG_URI: 'postgresql://user:pass@host:5432/db' },
      warn,
      buildQueue,
    });

    expect(result).toBe(fakeBoss);
    expect(warn).not.toHaveBeenCalled();
    expect(buildQueue).toHaveBeenCalledOnce();
    const config = buildQueue.mock.calls[0]?.[0];
    expect(config?.connectionString).toBe('postgresql://user:pass@host:5432/db');
    expect(config?.application_name).toBe('looprag-api');
  });
});

describe('ensureQueues (issue #118 — createQueue every app queue at boot BEFORE any producer send)', () => {
  it('creates ingest_document, webhook_delivery, DLQ, connector_sync and wiki_relink', async () => {
    // Arrange: a fake boss that records each created queue name.
    const created: string[] = [];
    const boss = {
      createQueue: vi.fn(async (name: string) => {
        created.push(name);
      }),
    } as unknown as PgBoss;

    // Act
    await ensureQueues(boss);

    // Assert: the two queues the DP9 hotfix was missing MUST be created…
    expect(created).toContain(JOB_NAMES.INGEST_DOCUMENT);
    expect(created).toContain(JOB_NAMES.CONNECTOR_SYNC);
    expect(created).toContain(JOB_NAMES.WIKI_RELINK);
    // …alongside the webhook + DLQ queues (regression: don't drop the existing ones).
    expect(created).toContain(JOB_NAMES.WEBHOOK_DELIVERY);
    expect(created).toContain(WEBHOOK_DELIVERY_DLQ_QUEUE_NAME);
    expect(created).toContain(JOB_NAMES.INGEST_SCAN);
    expect(boss.createQueue).toHaveBeenCalledTimes(6);
  });
});

describe('JOB_NAMES const', () => {
  it('is a frozen record with INGEST_DOCUMENT + WEBHOOK_DELIVERY entries', () => {
    expect(Object.isFrozen(JOB_NAMES)).toBe(true);
    expect(JOB_NAMES.INGEST_DOCUMENT).toBe('ingest_document');
    expect(JOB_NAMES.WEBHOOK_DELIVERY).toBe('webhook_delivery');
    expect(() => {
      // @ts-expect-error — runtime mutation forbidden by Object.freeze
      JOB_NAMES.INGEST_DOCUMENT = 'mutated';
    }).toThrow();
  });
});

describe('R4.1.6 T0.2 — WEBHOOK_DELIVERY send-options + DLQ name (EC-1 absorbed)', () => {
  it('WEBHOOK_DELIVERY_DLQ_QUEUE_NAME is the literal "webhook_delivery_dlq"', () => {
    expect(WEBHOOK_DELIVERY_DLQ_QUEUE_NAME).toBe('webhook_delivery_dlq');
  });

  it('WEBHOOK_DELIVERY_SEND_OPTIONS has all 5 v10-verified fields (NO retryDelayMax — EC-1)', () => {
    expect(WEBHOOK_DELIVERY_SEND_OPTIONS).toEqual({
      retryLimit: 5,
      retryDelay: 2,
      retryBackoff: true,
      expireInSeconds: 60,
      deadLetter: 'webhook_delivery_dlq',
    });
    // EC-1 invariant: retryDelayMax is NOT a v10 option — must NOT be set.
    expect('retryDelayMax' in WEBHOOK_DELIVERY_SEND_OPTIONS).toBe(false);
  });

  it('WEBHOOK_DELIVERY_SEND_OPTIONS is frozen', () => {
    expect(Object.isFrozen(WEBHOOK_DELIVERY_SEND_OPTIONS)).toBe(true);
  });

  it('typecheck guard — Pick narrows against PgBoss.SendOptions (compile-time)', () => {
    // F-pipe-1 mirror: if pg-boss bumps and renames a key, this line fails
    // to compile — surfacing the breakage BEFORE wiring code drift.
    const _typecheck: Readonly<
      Pick<PgBoss.SendOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff' | 'expireInSeconds' | 'deadLetter'>
    > = WEBHOOK_DELIVERY_SEND_OPTIONS;
    expect(_typecheck.retryLimit).toBe(5);
  });
});

describe('resolveQueue survives a pg-boss pool error (#202)', () => {
  // pg-boss builds a second pg.Pool inside the process and re-emits that pool's errors on
  // the PgBoss instance. With no 'error' listener on the instance, the same Postgres
  // restart that #202 describes for the API pool crashes the process through this one.
  // The real PgBoss is built here; its constructor opens no connection.
  const URI = 'postgresql://user:pass@host:5432/db';

  it('does not throw when the queue emits an error, and logs it with the credential redacted', () => {
    const warn = vi.fn<(msg: string) => void>();
    const queue = resolveQueue({ env: { LOOPRAG_PG_URI: URI }, warn });
    expect(queue).toBeDefined();
    if (queue === undefined) return;
    const terminated = new Error(`terminating connection due to administrator command (${URI})`);

    expect(() => queue.emit('error', terminated)).not.toThrow();

    expect(warn).toHaveBeenCalledOnce();
    const logged = warn.mock.calls[0]?.[0] ?? '';
    expect(logged).toMatch(/queue connection error/);
    expect(logged).toMatch(/terminating connection/);
    expect(logged).not.toContain(':pass@');
  });
});
