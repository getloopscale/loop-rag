/**
 * v9-M3 review follow-up — the SAME defect class as F-dom-1 (BLOCKER), one surface over.
 *
 * ── What was broken ──────────────────────────────────────────────────────────────────
 * `app.ts` resolves a logger once (`options.logger ?? createJsonLogger()`) for the
 * observability middleware and, after the F-dom-1 fix, for the external-call recorder.
 * `resolveCache` was still handed the RAW `options.logger`, gated on `!== undefined` —
 * and `server.ts` never sets it. So the production boot path built
 * `createPostgresCache(pool, undefined)`, and its three failure sinks
 * (`cache-store-pg.ts:48,67,80` — `cache_pg_get_failed`, `_set_failed`, `_delete_failed`)
 * were `logger?.warn(...)` against `undefined`: a Postgres cache failing EVERY operation
 * would degrade in total silence.
 *
 * Flagged honestly by the agent that fixed F-dom-1 as "the same trap, not audited".
 *
 * ── Why the seam is `createApp`, and why the assertion is on the ARGUMENT ────────────
 * The bug was never inside `resolveCache` — it was in what `app.ts` handed it. A test
 * calling `resolveCache({ pool })` directly passes both before and after the fix, which
 * is precisely the "test that cannot see the defect" this milestone's review kept
 * catching (mutant M5 survived 39 green tests for the same reason). My own first draft of
 * this file made exactly that mistake.
 *
 * So this asserts the composition root's OUTPUT: that `resolveCache` receives a defined
 * logger when the caller supplied none. That states the defect directly. It is a wiring
 * assertion, not an end-to-end one — driving a real PG cache failure through a route
 * would be stronger evidence, and is more machinery than a one-word fix warrants. Stated
 * so nobody reads this as proof the warning reached a terminal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';

const resolveCacheSpy = vi.fn();

vi.mock('../../src/server/providers/cache-selection.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/server/providers/cache-selection.js')>();
  return {
    ...actual,
    resolveCache: (opts: Parameters<typeof actual.resolveCache>[0]) => {
      resolveCacheSpy(opts);
      return actual.resolveCache(opts);
    },
  };
});

describe('cache logger wiring on the API path (review follow-up to F-dom-1)', () => {
  afterEach(() => {
    resolveCacheSpy.mockClear();
    vi.restoreAllMocks();
  });

  // `createApp` is imported STATICALLY at the top, not through `await import()` in here.
  //
  // The dynamic import cost ~3 s (transforming the `app.ts` graph) INSIDE the 5 s clock
  // of `testTimeout`, so the test failed on time, not on an assertion, whenever the
  // machine was loaded. Measured: 2 failures in 3 isolated runs, and a failure on the full
  // lane. A test that expires some runs and not others is indistinguishable from a real defect, and the
  // cost of that is the team learning to re-run until it passes.
  //
  // Static is safe here because Vitest hoists the `vi.mock` calls above all the
  // imports of the file: the `cache-selection` spy still applies. And there is no
  // `vi.resetModules()` or second case that needs a fresh graph, so the usual reason to
  // import inside the test does not apply.
  it('test_resolve_cache_receives_a_logger_when_the_caller_supplies_none', () => {
    // No `logger` key — exactly the shape `server.ts:172` passes in production.
    createApp({ ephemeral: true });

    expect(resolveCacheSpy, 'createApp must resolve the cache').toHaveBeenCalledTimes(1);
    const opts = resolveCacheSpy.mock.calls[0]?.[0] as { logger?: unknown } | undefined;
    expect(
      opts?.logger,
      'resolveCache must receive the RESOLVED logger, not an undefined options.logger — ' +
        'otherwise cache_pg_get/set/delete_failed warnings never leave the process',
    ).toBeDefined();
  });
});
