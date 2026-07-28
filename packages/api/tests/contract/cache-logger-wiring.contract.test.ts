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

  // `createApp` é importado ESTATICAMENTE no topo, não por `await import()` aqui dentro.
  //
  // O import dinâmico custava ~3 s (transform do grafo de `app.ts`) DENTRO do relógio de 5 s
  // do `testTimeout`, então o teste falhava por tempo — não por asserção — sempre que a
  // máquina estava carregada. Medido: 2 falhas em 3 execuções isoladas, e falha na lane
  // cheia. Um teste que expira ora sim ora não é indistinguível de um defeito real, e o
  // custo disso é o time aprender a re-rodar até passar.
  //
  // Estático é seguro aqui porque o Vitest içа as chamadas `vi.mock` para acima de todos os
  // imports do arquivo: o spy de `cache-selection` continua valendo. E não há
  // `vi.resetModules()` nem segundo caso que precise de um grafo novo — a razão usual para
  // importar dentro do teste não se aplica.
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
