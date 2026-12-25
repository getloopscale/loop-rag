/**
 * #134: the worker gated PRESENCE, not SHAPE, of `LOOPRAG_PG_URI`.
 *
 * ── The defect ───────────────────────────────────────────────────────────────────────
 * `resolvePool` and `resolveQueue` return `undefined` only when the variable is
 * absent or empty; neither validates the `postgres://` / `postgresql://` prefix.
 * The worker's only gate was `pool === undefined || queue === undefined`, so a
 * MALFORMED value (`mysql://x`, `not-a-uri`) got through, and `pg` fell back to the libpq
 * defaults, connecting cleanly to a phantom database on localhost.
 *
 * This is verbatim the failure mode that ADR 0008 **D2** exists to prevent. The shape
 * validation was applied to the HTTP entrypoint in v9-M1 (`server.ts` calls
 * `validateBootEnvironment`) and never to the worker, the second long-lived process.
 *
 * The ADR itself states in Context that *"The worker entrypoint already refuses to boot
 * without a database"*: true for the ABSENT case, false for the MALFORMED one. A
 * sentence that leaves the reader with a false impression of parity between the two entrypoints.
 *
 * ── Why the test is here and not in env-guard ────────────────────────────────────────
 * `validateBootEnvironment` already has its own coverage and always rejected an invalid shape. The
 * defect was never in it: it was in the worker NOT CALLING IT. A test that exercised
 * the guard directly would pass before and after the fix, which is the "proof that does not see the
 * defect". The assertion has to be about the behaviour of `bootWorker`.
 */
import { describe, expect, it, vi } from 'vitest';
import { bootWorker } from '../../src/worker.js';

/** Loader that EXPLODES if called: reaching it is already the failure. */
function loaderThatMustNotRun(): never {
  throw new Error('bootWorker loaded modules with a malformed LOOPRAG_PG_URI');
}

function harness(pgUri: string) {
  const errors: string[] = [];
  const exit = vi.fn((_code: number) => undefined as never);
  return {
    errors,
    exit,
    run: () =>
      bootWorker({
        env: { LOOPRAG_PG_URI: pgUri } as NodeJS.ProcessEnv,
        logFns: {
          info: () => undefined,
          warn: () => undefined,
          error: (msg: string) => {
            errors.push(msg);
          },
        },
        exit,
        loadModules: loaderThatMustNotRun as never,
      }),
  };
}

describe('worker boot: SHAPE validation of LOOPRAG_PG_URI (#134, ADR 0008 D2)', () => {
  // One per line: each is a form of "present but not a Postgres URI".
  for (const malformed of ['mysql://user@host/db', 'not-a-uri', 'http://localhost:5432', '   ']) {
    it(`test_worker_refuses_boot_when_pg_uri_is_malformed: ${JSON.stringify(malformed)}`, async () => {
      const h = harness(malformed);

      await h.run();

      // (1) it refused, and the refusal NAMES the variable, so the operator knows what to fix.
      expect(h.errors.join('\n')).toContain('LOOPRAG_PG_URI');
      // (2) and it never loaded any module: if it had, the loader would have
      //     thrown with another message and assertion (1) would fail for the wrong reason.
      expect(h.errors.join('\n')).not.toContain('loaded modules');
    });
  }

  it('test_worker_does_not_call_process_exit_directly (ADR 0008 D3)', async () => {
    // D3 rejects `process.exit()` by name: with stdout in a pipe (Docker, k8s, CI), Node
    // writes are asynchronous and `process.exit()` DISCARDS the buffer. The refusal
    // message is emitted and lost exactly where it matters most.
    //
    // The server was fixed (`process.exitCode = 1`); the worker was left behind. This
    // assertion is about the SOURCE because the effect, output lost in a pipe, cannot be observed
    // from inside the test process itself.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');
    const active = src
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//'));
    expect(active.join('\n')).not.toContain('process.exit(');
  });
});
