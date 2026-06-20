/**
 * r6-api-webhook-outbox — reconciler unit tests (T4.1).
 *
 * Covers: re-enqueue of an orphan, idempotency across two runs (singletonKey
 * dedup), no-op on empty claim, best-effort continue on send failure, and the
 * reentrancy guard that skips overlapping ticks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OrphanedDelivery } from '../store/webhook-endpoints-store.js';

import { runReconcileOnce, startReconciler, type ReconcileDeps } from './webhook-reconciler.js';

interface FakeQueue {
  send: ReturnType<typeof vi.fn>;
  /** delivery_ids that produced an ACTIVE job (after singletonKey dedup). */
  active: Set<string>;
}

/**
 * A fake queue whose `send` dedups by singletonKey (mirrors pg-boss behavior).
 * `failKeys` lets a test make `send` throw for specific delivery ids without
 * a separate async `mockImplementation` (which trips no-misused-promises).
 */
function makeQueue(failKeys: ReadonlySet<string> = new Set()): FakeQueue {
  const active = new Set<string>();
  const send = vi.fn(async (_name: string, _data: unknown, opts?: { singletonKey?: string }) => {
    const key = opts?.singletonKey;
    if (key !== undefined && failKeys.has(key)) throw new Error('boss down');
    if (key !== undefined) {
      if (active.has(key)) return null; // deduped — no second job
      active.add(key);
    }
    return 'job-id';
  });
  return { send, active };
}

function makeRepo(orphans: OrphanedDelivery[]) {
  const stamped: string[] = [];
  return {
    stamped,
    claimOrphanedDeliveries: vi.fn(async () => orphans),
    stampEnqueued: vi.fn(async (id: string) => {
      stamped.push(id);
    }),
  };
}

const ORPHAN: OrphanedDelivery = { id: 'wd_1', endpoint_id: 'we_1', payload: { a: 1 } };

function deps(repo: ReturnType<typeof makeRepo>, queue: FakeQueue): ReconcileDeps {
  return {
    repo,
    queue: queue as unknown as ReconcileDeps['queue'],
    batchLimit: 50,
    orphanAgeMs: 60_000,
    now: () => new Date('2026-06-19T00:00:00Z'),
    logger: { warn: vi.fn(), info: vi.fn() },
  };
}

describe('runReconcileOnce', () => {
  it('reconcile_reenqueues_orphan — claims one orphan, sends with singletonKey, stamps enqueued', async () => {
    const repo = makeRepo([ORPHAN]);
    const queue = makeQueue();

    const result = await runReconcileOnce(deps(repo, queue));

    expect(queue.send).toHaveBeenCalledTimes(1);
    expect(queue.send.mock.calls[0]?.[2]).toMatchObject({ singletonKey: 'wd_1' });
    expect(repo.stamped).toEqual(['wd_1']);
    expect(result).toEqual({ claimed: 1, reEnqueued: 1 });
  });

  it('reconcile_is_idempotent_two_runs — two passes over the same orphan yield <=1 effective job', async () => {
    const queue = makeQueue();
    // Both runs claim the same orphan (it stays orphan until stamped); the
    // singletonKey-deduping queue must collapse to one active job.
    const repo = makeRepo([ORPHAN]);

    await runReconcileOnce(deps(repo, queue));
    await runReconcileOnce(deps(repo, queue));

    expect(queue.send).toHaveBeenCalledTimes(2); // attempted twice
    expect(queue.active.size).toBe(1); // but only one ACTIVE job (deduped)
  });

  it('reconcile_noop_when_no_orphans — empty claim performs zero sends', async () => {
    const repo = makeRepo([]);
    const queue = makeQueue();

    const result = await runReconcileOnce(deps(repo, queue));

    expect(queue.send).not.toHaveBeenCalled();
    expect(result).toEqual({ claimed: 0, reEnqueued: 0 });
  });

  it('reconcile_continues_after_send_failure — row k failure does not stop the batch and is not stamped', async () => {
    const orphans: OrphanedDelivery[] = [
      { id: 'wd_a', endpoint_id: 'we_1', payload: {} },
      { id: 'wd_b', endpoint_id: 'we_1', payload: {} },
      { id: 'wd_c', endpoint_id: 'we_1', payload: {} },
    ];
    const repo = makeRepo(orphans);
    // Fail on the middle row only.
    const queue = makeQueue(new Set(['wd_b']));

    const result = await runReconcileOnce(deps(repo, queue));

    expect(queue.send).toHaveBeenCalledTimes(3); // all attempted
    expect(repo.stamped).toEqual(['wd_a', 'wd_c']); // wd_b NOT stamped → stays orphan
    expect(result).toEqual({ claimed: 3, reEnqueued: 2 });
  });
});

describe('startReconciler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reconcile_skips_reentrant_tick — a tick firing while a pass runs is skipped', async () => {
    let resolveClaim: (v: OrphanedDelivery[]) => void = () => {};
    const claimGate = new Promise<OrphanedDelivery[]>((r) => {
      resolveClaim = r;
    });
    const repo = {
      stamped: [] as string[],
      claimOrphanedDeliveries: vi.fn(() => claimGate), // first tick blocks here
      stampEnqueued: vi.fn(async () => {}),
    };
    const queue = makeQueue();
    const handle = startReconciler(deps(repo, queue), 10);

    await vi.advanceTimersByTimeAsync(10); // tick 1 — starts, blocks on claimGate
    await vi.advanceTimersByTimeAsync(10); // tick 2 — should be SKIPPED (running)
    expect(repo.claimOrphanedDeliveries).toHaveBeenCalledTimes(1);

    resolveClaim([]); // let tick 1 finish
    await vi.advanceTimersByTimeAsync(10); // tick 3 — runs now (not running)
    expect(repo.claimOrphanedDeliveries).toHaveBeenCalledTimes(2);

    handle.stop();
  });
});
