/**
 * #134 — o worker gateava PRESENÇA, não FORMA, do `LOOPKNOWLEDGE_PG_URI`.
 *
 * ── O defeito ────────────────────────────────────────────────────────────────────────
 * `resolvePool` e `resolveQueue` devolvem `undefined` apenas quando a variável está
 * ausente ou vazia; nenhum dos dois valida o prefixo `postgres://` / `postgresql://`.
 * O único gate do worker era `pool === undefined || queue === undefined`, então um valor
 * MALFORMADO (`mysql://x`, `not-a-uri`) passava, e o `pg` caía nos defaults de libpq —
 * conectando limpamente a um banco fantasma em localhost.
 *
 * Isto é verbatim o modo de falha que a ADR 0008 **D2** existe para impedir. A validação
 * de forma foi aplicada ao entrypoint HTTP no v9-M1 (`server.ts` chama
 * `validateBootEnvironment`) e nunca ao worker — o segundo processo de vida longa.
 *
 * A própria ADR afirma no Context que *"The worker entrypoint already refuses to boot
 * without a database"*: verdadeiro para o caso AUSENTE, falso para o MALFORMADO. Uma
 * frase que deixa o leitor com impressão falsa de paridade entre os dois entrypoints.
 *
 * ── Por que o teste é aqui e não no env-guard ────────────────────────────────────────
 * `validateBootEnvironment` já tem cobertura própria e sempre rejeitou forma inválida. O
 * defeito nunca esteve nele — esteve em o worker NÃO O CHAMAR. Um teste que exercitasse
 * o guard diretamente passaria antes e depois da correção, que é a "prova que não vê o
 * defeito". A asserção tem de ser sobre o comportamento de `bootWorker`.
 */
import { describe, expect, it, vi } from 'vitest';
import { bootWorker } from '../../src/worker.js';

/** Loader que EXPLODE se for chamado: chegar até ele já é a falha. */
function loaderThatMustNotRun(): never {
  throw new Error('bootWorker carregou módulos com LOOPKNOWLEDGE_PG_URI malformado');
}

function harness(pgUri: string) {
  const errors: string[] = [];
  const exit = vi.fn((_code: number) => undefined as never);
  return {
    errors,
    exit,
    run: () =>
      bootWorker({
        env: { LOOPKNOWLEDGE_PG_URI: pgUri } as NodeJS.ProcessEnv,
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

describe('worker boot — validação de FORMA do LOOPKNOWLEDGE_PG_URI (#134, ADR 0008 D2)', () => {
  // Um por linha: cada um é uma forma de "presente mas não é uma URI de Postgres".
  for (const malformed of ['mysql://user@host/db', 'not-a-uri', 'http://localhost:5432', '   ']) {
    it(`test_worker_recusa_boot_quando_pg_uri_e_malformado: ${JSON.stringify(malformed)}`, async () => {
      const h = harness(malformed);

      await h.run();

      // (1) recusou — e a recusa NOMEIA a variável, para que o operador saiba o que corrigir.
      expect(h.errors.join('\n')).toContain('LOOPKNOWLEDGE_PG_URI');
      // (2) e não chegou a carregar módulo nenhum: se tivesse chegado, o loader teria
      //     explodido com outra mensagem e a asserção (1) falharia por motivo errado.
      expect(h.errors.join('\n')).not.toContain('carregou módulos');
    });
  }

  it('test_worker_nao_usa_process_exit_direto (ADR 0008 D3)', async () => {
    // D3 rejeita `process.exit()` pelo nome: com stdout num pipe — Docker, k8s, CI — as
    // escritas do Node são assíncronas e `process.exit()` DESCARTA o buffer. A mensagem de
    // recusa é emitida e perdida exatamente onde ela mais importa.
    //
    // O server foi corrigido (`process.exitCode = 1`); o worker ficou para trás. Esta
    // asserção é sobre o FONTE porque o efeito — saída perdida num pipe — não é observável
    // de dentro do próprio processo de teste.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');
    const active = src
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//'));
    expect(active.join('\n')).not.toContain('process.exit(');
  });
});
