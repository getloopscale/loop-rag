/**
 * v9-M3 T1.1 — the promoted `withTimeout` helper.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T1.1
 *
 * The implementation is NOT new: it is promoted verbatim in behaviour from the
 * private copy in `tavily-web-search.ts:69-85`, which already merged a caller signal
 * with a timeout controller and returned a `clear()` (`parsimony-ladder.md` rung 4 —
 * reuse before you write). These tests are new: the private copy had none of its own,
 * so promoting it without them would move untested code into a shared position where
 * three call sites depend on it.
 */
import { describe, expect, it, vi } from 'vitest';

import { withTimeout } from './with-timeout.js';

describe('withTimeout', () => {
  it('test_with_timeout_aborts_when_caller_signal_aborts', () => {
    const caller = new AbortController();
    const { signal, clear } = withTimeout(caller.signal, 60_000);

    expect(signal.aborted).toBe(false);
    caller.abort();

    expect(signal.aborted).toBe(true);
    clear();
  });

  it('test_with_timeout_aborts_when_deadline_fires', () => {
    vi.useFakeTimers();
    try {
      const { signal, clear } = withTimeout(undefined, 1_000);

      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1_001);

      expect(signal.aborted).toBe(true);
      clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it('test_with_timeout_clear_removes_listener_and_timer', () => {
    vi.useFakeTimers();
    try {
      const caller = new AbortController();
      const { signal, clear } = withTimeout(caller.signal, 1_000);

      clear();

      expect(vi.getTimerCount()).toBe(0);
      // After clear(), the derived signal is detached from the caller.
      caller.abort();
      expect(signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('test_with_timeout_short_circuits_a_pre_aborted_caller_signal', () => {
    const caller = new AbortController();
    caller.abort();

    const { signal, clear } = withTimeout(caller.signal, 60_000);

    expect(signal.aborted).toBe(true);
    clear();
  });

  it('test_with_timeout_works_without_a_caller_signal', () => {
    const { signal, clear } = withTimeout(undefined, 60_000);
    expect(signal.aborted).toBe(false);
    clear();
  });

  // --- Concurrency (plan § T1.1 Concurrency tests) ---------------------------

  it('no listener accumulates on a caller signal reused across many calls', () => {
    // A long-lived caller signal (one per worker job, reused per chunk) must not grow
    // a listener per derived timeout. Without clear() this leaks silently until the
    // job ends — invisible to any single-call test.
    const caller = new AbortController();
    let live = 0;
    vi.spyOn(caller.signal, 'addEventListener').mockImplementation(() => {
      live += 1;
    });
    vi.spyOn(caller.signal, 'removeEventListener').mockImplementation(() => {
      live -= 1;
    });

    for (let i = 0; i < 25; i += 1) withTimeout(caller.signal, 60_000).clear();

    expect(live).toBe(0);
  });

  it('both abort orderings produce exactly one abort, never a double-abort throw', () => {
    vi.useFakeTimers();
    try {
      // Ordering A — caller first, then the deadline would have fired.
      const a = new AbortController();
      const first = withTimeout(a.signal, 1_000);
      let aborts = 0;
      first.signal.addEventListener('abort', () => {
        aborts += 1;
      });
      a.abort();
      vi.advanceTimersByTime(2_000);
      expect(aborts).toBe(1);
      first.clear();

      // Ordering B — deadline first, then the caller aborts afterwards.
      const b = new AbortController();
      const second = withTimeout(b.signal, 1_000);
      let aborts2 = 0;
      second.signal.addEventListener('abort', () => {
        aborts2 += 1;
      });
      vi.advanceTimersByTime(1_001);
      b.abort();
      expect(aborts2).toBe(1);
      second.clear();
    } finally {
      vi.useRealTimers();
    }
  });
});
