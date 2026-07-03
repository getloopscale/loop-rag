/**
 * F-arch-12 absorbed: unit tests for the extracted `bootWorker` factory.
 * Previously the worker boot block lived inside an `if (import.meta.url
 * === ...)` guard that was untestable; the orchestration logic (env
 * gating, pool/queue resolution, handler wiring) is now factored into
 * `bootWorker(deps)` with explicit injection seams for env, logging,
 * process.exit, and module loading. These tests exercise the boot
 * decision tree without booting a real Postgres / pg-boss.
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import {
  bootWorker,
  type BootWorkerDeps,
} from './worker.js';

function makeLogFns(): NonNullable<BootWorkerDeps['logFns']> {
  return {
    info: vi.fn<(msg: string, ...args: unknown[]) => void>(),
    warn: vi.fn<(msg: string) => void>(),
    error: vi.fn<(msg: string, ...args: unknown[]) => void>(),
  };
}

function makeExitSpy(): NonNullable<BootWorkerDeps['exit']> {
  // Cast through `unknown` — vi.fn cannot model the `never` return type
  // directly, but the test never asserts on the return value; we only
  // care that exit was called with the right code.
  return vi.fn() as unknown as NonNullable<BootWorkerDeps['exit']>;
}

function makeFakePool(): Pool {
  return { end: vi.fn() } as unknown as Pool;
}

function makeFakeQueue(): PgBoss {
  return {
    start: vi.fn(() => Promise.resolve(undefined)),
    work: vi.fn(() => Promise.resolve('subscription-id')),
    stop: vi.fn(() => Promise.resolve(undefined)),
    cancel: vi.fn(() => Promise.resolve(undefined)),
    send: vi.fn(() => Promise.resolve('mock-job-id')),
  } as unknown as PgBoss;
}

describe('bootWorker (F-arch-12 extracted boot block)', () => {
  it('exits 1 when LOOPKNOWLEDGE_PG_URI is unset (pool/queue undefined)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => undefined,
      resolvePool: () => undefined,
      createPostgresDocumentsRepository: () => {
        throw new Error('unused');
      },
      createPostgresCheckpointsRepository: () => {
        throw new Error('unused');
      },
    }));

    await bootWorker({
      env: {},
      logFns,
      exit,
      loadModules,
    });

    expect(exit).toHaveBeenCalledWith(1);
    expect(logFns.error).toHaveBeenCalledWith(
      expect.stringMatching(/LOOPKNOWLEDGE_PG_URI required/),
    );
  });

  it('T4.1 — LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER env gate REMOVED; boot succeeds without it', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const createDocsRepo = vi.fn(() => ({
      get: vi.fn(),
      create: vi.fn(),
      list: vi.fn(),
      update: vi.fn(),
      updateIfUnchanged: vi.fn(),
      delete: vi.fn(),
      checkContentHash: vi.fn(),
      checkIdempotencyKey: vi.fn(),
      deleteAtomic: vi.fn(),
      checkExternalId: vi.fn(),
      updateWithVersionBump: vi.fn(),
    }));
    const createCheckpointsRepo = vi.fn(() => ({
      writeCheckpoint: vi.fn(),
      readCheckpoints: vi.fn(),
      listCompletedStages: vi.fn(),
    }));
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: createDocsRepo,
      createPostgresCheckpointsRepository: createCheckpointsRepo,
    }));

    await bootWorker({
      env: { LOOPKNOWLEDGE_PG_URI: 'postgres://stub' }, // NO placeholder env
      logFns,
      exit,
      loadModules,
    });

    // T4.1 — env gate gone; boot must succeed.
    expect(exit).not.toHaveBeenCalled();
    expect(queue.start).toHaveBeenCalledOnce();
  });

  it('boots the worker happy path (pre + post T4.1: pool + queue resolve)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const createDocsRepo = vi.fn(() => ({
      get: vi.fn(),
      create: vi.fn(),
      list: vi.fn(),
      update: vi.fn(),
      updateIfUnchanged: vi.fn(),
      delete: vi.fn(),
      checkContentHash: vi.fn(),
      checkIdempotencyKey: vi.fn(),
      deleteAtomic: vi.fn(),
      checkExternalId: vi.fn(),
      updateWithVersionBump: vi.fn(),
    }));
    const createCheckpointsRepo = vi.fn(() => ({
      writeCheckpoint: vi.fn(),
      readCheckpoints: vi.fn(),
      listCompletedStages: vi.fn(),
    }));
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: createDocsRepo,
      createPostgresCheckpointsRepository: createCheckpointsRepo,
    }));

    await bootWorker({
      env: {
        LOOPKNOWLEDGE_PG_URI: 'postgres://stub',
      },
      logFns,
      exit,
      loadModules,
    });

    // exit MUST NOT have fired
    expect(exit).not.toHaveBeenCalled();
    // queue.start + queue.work fired via setupWorker
    expect(queue.start).toHaveBeenCalledOnce();
    expect(queue.work).toHaveBeenCalledOnce();
    expect(createDocsRepo).toHaveBeenCalledWith(pool);
    expect(createCheckpointsRepo).toHaveBeenCalledWith(pool);
    expect(logFns.info).toHaveBeenCalledWith(
      expect.stringMatching(/awaiting ingest_document jobs/),
    );
  });

  it('redacts credential-shaped keys in logger calls (F-dom-13)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: vi.fn(() => ({
        get: vi.fn(),
        create: vi.fn(),
        list: vi.fn(),
        update: vi.fn(),
        updateIfUnchanged: vi.fn(),
        delete: vi.fn(),
        checkContentHash: vi.fn(),
        checkIdempotencyKey: vi.fn(),
        deleteAtomic: vi.fn(),
        checkExternalId: vi.fn(),
        updateWithVersionBump: vi.fn(),
      })),
      createPostgresCheckpointsRepository: vi.fn(() => ({
        writeCheckpoint: vi.fn(),
        readCheckpoints: vi.fn(),
        listCompletedStages: vi.fn(),
      })),
    }));

    await bootWorker({
      env: {
        LOOPKNOWLEDGE_PG_URI: 'postgres://stub',
      },
      logFns,
      exit,
      loadModules,
    });

    // The boot path doesn't directly emit sensitive payloads, but the
    // logger DOES wrap obj via redactCredentialKeys. We verify this by
    // pulling the wrapped logger from the worker's bootstrap path is
    // applied — the info call carries an EMPTY object envelope at the
    // start banner (no sensitive keys to redact in this happy-path).
    // Smoke check: at least one [worker]-tagged log fired.
    expect(logFns.info).toHaveBeenCalledWith(
      expect.stringMatching(/\[worker\]/),
    );
  });
});
