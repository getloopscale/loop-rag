/**
 * #105 / #146 — a lane de integração não é isolada de OUTRA lane.
 *
 * ── O defeito, medido ────────────────────────────────────────────────────────────────
 * `truncateAll()` roda `TRUNCATE ... CASCADE` no `beforeEach`. `fileParallelism: false`
 * serializa os arquivos DENTRO de uma lane, e por isso cada lane isolada é estável — 3/3
 * verdes em `core` e 3/3 em `api`, medido. O que nada serializa é uma lane contra a OUTRA:
 * as duas apontam para o mesmo banco, e o TRUNCATE de uma aterrissa no meio do seed da
 * outra.
 *
 * Forçando as duas simultâneas (2026-07-28, mesmo banco):
 *
 *     core  30 falhas de 317      api  21 falhas de 175, 7 delas SQLSTATE 23503
 *
 * ── Por que o CI passa hoje, e por que isso não é conforto ───────────────────────────
 * O job noturno roda `pnpm -r test:integration`. `pnpm -r` ordena por dependência, e
 * `@usetheo/rag-api` depende de `@usetheo/rag` — então as lanes nunca são concorrentes.
 * A proteção é REAL mas ACIDENTAL: ninguém a escolheu, nada a declara, e ela desaparece
 * sozinha no dia em que api deixar de depender de core, ou em que um terceiro pacote com
 * lane própria não depender de nenhum dos dois. O sintoma que volta é exatamente o das
 * issues: arquivos que passam sozinhos falham em conjunto, e a falha migra de arquivo a
 * cada execução conforme o entrelaçamento.
 *
 * ── A correção, e por que é esta ─────────────────────────────────────────────────────
 * Um lock consultivo do próprio Postgres, adquirido na primeira `truncateAll()` do
 * processo e mantido até `closePool()`. A exclusão passa a ser garantida pelo BANCO, que
 * é o recurso disputado — não pelo executor de testes, que é quem por acaso serializava.
 * Vale para qualquer invocador: `pnpm -r`, `--filter`, dois terminais, um workflow futuro.
 *
 * A alternativa de acrescentar `--workspace-concurrency=1` ao comando do CI protegeria
 * UMA linha de UM workflow e deixaria todas as outras portas abertas — trocaria um
 * acidente por outro.
 *
 * Locks consultivos são de SESSÃO: se o processo morrer, a conexão cai e o lock é
 * liberado pelo servidor. Não há estado preso a limpar depois de um crash.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requireDbUrl } from './env.js';
import { LANE_LOCK_CLASS, LANE_LOCK_OBJ, getPool, setupCleanDb } from './db.js';

const HAS_DB = process.env['THEORAG_PG_URI'] !== undefined;

describe.skipIf(!HAS_DB)('lane lock — exclusão entre lanes (#105, #146)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_truncate_adquire_lock_exclusivo_da_lane', async () => {
    // `setupCleanDb` já chamou `truncateAll` no beforeEach; se o lock não foi tomado
    // ali, ele não é tomado em lugar nenhum — TRUNCATE é o único ponto por onde toda
    // lane obrigatoriamente passa.
    const pool = await getPool();

    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND granted`,
      [LANE_LOCK_CLASS, LANE_LOCK_OBJ],
    );

    expect(rows[0]?.n).toBeGreaterThan(0);
  });

  it('test_outra_lane_nao_consegue_o_mesmo_lock', async () => {
    // A asserção que importa não é "existe um lock" — é que ele EXCLUI. Uma segunda
    // conexão, representando a outra lane, tenta o mesmo lock sem bloquear. Se ela
    // conseguir, o lock não serializa nada e o teste acima estaria medindo teatro.
    const outraLane = new Pool({ connectionString: requireDbUrl(), max: 1 });
    try {
      const { rows } = await outraLane.query<{ taken: boolean }>(
        'SELECT pg_try_advisory_lock($1, $2) AS taken',
        [LANE_LOCK_CLASS, LANE_LOCK_OBJ],
      );

      expect(rows[0]?.taken).toBe(false);
    } finally {
      await outraLane.end();
    }
  });
});
