/**
 * A coleção padrão é por INQUILINO, não uma por instalação.
 *
 * `collections_one_default` é um índice único parcial (`WHERE is_default = true`).
 * Até a migration 0028 ele cobria só `(is_default)`, e o predicado admite uma
 * única linha na tabela inteira: o primeiro cliente que marcasse uma coleção
 * como padrão trancava todos os outros para fora da mesma capacidade. Medido
 * antes da correção, com a cadeia completa aplicada:
 *
 *   Key (is_default)=(t) already exists
 *
 * Não é vazamento — nenhum cliente vê o dado do outro. É acoplamento: o segundo
 * em diante perde uma capacidade por causa do primeiro, e o erro ainda confirma
 * que a chave existe em algum lugar.
 *
 * O teste fixa as DUAS metades, porque corrigir só a primeira produziria um
 * índice que não serve para nada: dois inquilinos podem ter a sua padrão, e o
 * mesmo inquilino continua não podendo ter duas.
 *
 * @see packages/core/src/infrastructure/db/migrations/0028_default_collection_per_workspace.sql
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

describeIntegration('collections — a padrão é por workspace (0028)', () => {
  setupCleanDb({ beforeEach, afterAll });

  const insertDefault = async (id: string, workspace: string): Promise<void> => {
    const pool = await getPool();
    await pool.query(
      `INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING`,
      [workspace],
    );
    // O NOME é derivado do id, não do workspace. Duas coleções do mesmo
    // inquilino com o mesmo nome colidiriam antes, em `collections_workspace_name`
    // — e o teste passaria pelo motivo errado, afirmando sobre o índice de nome
    // enquanto acredita estar afirmando sobre o de padrão.
    await pool.query(
      `INSERT INTO collections (id, workspace_id, name, is_default) VALUES ($1, $2, $3, true)`,
      [id, workspace, `padrao-${id}`],
    );
  };

  it('dois workspaces podem ter, cada um, a sua coleção padrão', async () => {
    await insertDefault('col-ws-a', 'ws-default-a');
    // Antes da 0028 esta segunda linha falhava com 23505, e o motivo era o
    // primeiro inquilino ter chegado antes.
    await insertDefault('col-ws-b', 'ws-default-b');

    const pool = await getPool();
    const { rows } = await pool.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM collections WHERE is_default = true ORDER BY workspace_id`,
    );
    expect(rows.map((r) => r.workspace_id)).toEqual(['ws-default-a', 'ws-default-b']);
  });

  it('o mesmo workspace continua não podendo ter duas', async () => {
    // A outra metade: alargar a chave não pode transformar o índice em enfeite.
    await insertDefault('col-unica', 'ws-default-c');

    // A asserção é sobre a CONSTRAINT, não sobre a frase: o texto do erro do
    // Postgres não nomeia o índice (ele vai no campo `constraint`), e casar a
    // frase aceitaria qualquer outra violação de unicidade como se fosse esta.
    const erro = await insertDefault('col-segunda', 'ws-default-c').catch(
      (e: unknown) => e as { code?: string; constraint?: string },
    );
    expect(erro?.code, 'esperada violação de unicidade').toBe('23505');
    expect(erro?.constraint).toBe('collections_one_default');
  });
});
