import { Pool } from 'pg';
import type { PoolClient } from 'pg';

import { requireDbUrl } from './env.js';

let _pool: Pool | undefined;
let _verified = false;

/**
 * Lazy-init shared pg.Pool for integration tests in looprag-api.
 * First call verifies pgvector extension is present (fail-fast on a
 * non-pgvector container). Mirror of packages/rag/_helpers/db.ts.
 */
export async function getPool(): Promise<Pool> {
  if (_pool === undefined) {
    _pool = new Pool({ connectionString: requireDbUrl() });
  }
  if (!_verified) {
    const result = await _pool.query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname='vector'",
    );
    if (result.rows.length === 0) {
      throw new Error(
        'pgvector extension not installed in $LOOPKNOWLEDGE_PG_URI database. ' +
          'Run: psql $LOOPKNOWLEDGE_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector" ' +
          'OR run `pnpm --filter looprag-api run migrate`, which does it automatically.',
      );
    }
    // Mirror migration 0002_add_text_search (FTS tsvector + GIN) which
    // `db:push` does NOT run (raw-SQL generated column). The keyword + hybrid
    // retrievers REQUIRE `chunks.text_search`; idempotent so re-runs are safe.
    await _pool.query(
      "ALTER TABLE chunks ADD COLUMN IF NOT EXISTS text_search tsvector " +
        "GENERATED ALWAYS AS (to_tsvector('english', text)) STORED",
    );
    await _pool.query(
      'CREATE INDEX IF NOT EXISTS chunks_text_search_idx ON chunks USING GIN (text_search)',
    );
    _verified = true;
  }
    // O lock de lane e tomado AQUI, na unica porta que todo teste de integracao
    // atravessa — e nao em `truncateAll`. Motivo medido (#105/#146): tres arquivos
    // fazem `TRUNCATE` cru sem passar por `truncateAll`, um deles em `workspaces`,
    // e foi exatamente ele que continuou quebrando `collections` da outra lane
    // depois que o lock so cobria `truncateAll`. Uma guarda que depende de cada
    // autor lembrar de chama-la nao e uma guarda — e a mesma falha de meia-guarda
    // fechada na #131.
    await acquireLaneLock(_pool);
  return _pool;
}

/**
 * TRUNCATE collections for isolation between tests. Slice-mínimo: only
 * `collections` exists in the API package's scope; documents/chunks/etc
 * land when R4.1.3+ slices arrive.
 *
 * CASCADE handles downstream FKs to collections (documents.collection_id
 * is ON DELETE CASCADE) so we are safe even if a test happened to insert
 * a document referencing the collection.
 */
/**
 * Lock consultivo que serializa uma LANE de integração inteira contra as outras (#105,
 * #146). `fileParallelism: false` serializa arquivos dentro de uma lane; nada serializa
 * `core` contra `api`, que compartilham este banco. Medido em 2026-07-28, com as duas
 * lanes forçadas simultâneas: 30 falhas em core, 21 em api, 7 delas SQLSTATE 23503 —
 * TRUNCATE de uma lane aterrissando no meio do seed da outra.
 *
 * O CI passa hoje porque `pnpm -r` ordena por dependência e api depende de core. Isso é
 * proteção ACIDENTAL: some no dia em que essa dependência mudar. A exclusão pertence ao
 * recurso disputado — o banco — e não ao executor de testes.
 *
 * Forma de dois inteiros (não o bigint) porque `pg_locks` expõe `classid`/`objid`
 * diretamente assim, e o teste de contrato precisa poder AFIRMAR que o lock existe.
 */
export const LANE_LOCK_CLASS = 7203;
export const LANE_LOCK_OBJ = 1990;

let _lockClient: PoolClient | undefined;

/**
 * Toma o lock uma vez por processo e o mantém até `closePool()`. Idempotente.
 *
 * Bloqueia enquanto a outra lane roda — é o ponto inteiro. Por isso `hookTimeout` nas
 * configs de integração acomoda a espera: um hook que espera acesso exclusivo ao banco
 * está trabalhando, não travado.
 *
 * Locks consultivos são de sessão: se este processo morrer, o servidor libera sozinho.
 */
async function acquireLaneLock(pool: Pool): Promise<void> {
  if (_lockClient !== undefined) return;
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1, $2)', [LANE_LOCK_CLASS, LANE_LOCK_OBJ]);
  } catch (err) {
    client.release();
    throw err;
  }
  _lockClient = client;
}

async function releaseLaneLock(): Promise<void> {
  const client = _lockClient;
  if (client === undefined) return;
  _lockClient = undefined;
  // A conexão volta ao pool VIVA, então a sessão sobrevive e o lock com ela — o unlock
  // explícito é obrigatório, não zelo. `release(true)` a destruiria como rede de
  // segurança, mas destruir conexão a cada arquivo desperdiça o pool.
  try {
    await client.query('SELECT pg_advisory_unlock($1, $2)', [LANE_LOCK_CLASS, LANE_LOCK_OBJ]);
  } finally {
    client.release();
  }
}

/**
 * Restaura as linhas que as MIGRACOES estabelecem como invariante do schema, e que
 * `TRUNCATE` apaga junto com os dados de teste (#105/#146, segundo defeito).
 *
 *   0003_workspace_isolation.sql  workspaces('default')  +  collections.workspace_id
 *                                 DEFAULT 'default' NOT NULL
 *   0004_workspace_members.sql    users('default-owner') +  workspace_users(default,…)
 *
 * `members-pg.integration.test.ts` trunca `workspaces` para testar a logica de membros e
 * re-semeia apenas as SUAS proprias workspaces. A linha 'default' ficava destruida — e
 * como `collections.workspace_id` cai nela por DEFAULT, todo `INSERT INTO collections`
 * sem workspace explicito passava a violar FK. Medido: rodar a lane da api ANTES da de
 * core quebra `schema-introspection` mesmo SEM concorrencia alguma. Nao era corrida; era
 * dano que sobrevive ao lock.
 *
 * Chamado de `truncateAll` em vez de consertado dentro de `members-pg` de proposito: um
 * conserto local depende de todo autor futuro lembrar de restaurar o que truncou. Aqui a
 * baseline volta sozinha no proximo `beforeEach`, venha o dano de onde vier.
 *
 * Idempotente por `ON CONFLICT DO NOTHING` — custo desprezivel, e o preco de nao depender
 * de disciplina.
 */
export async function restoreMigrationBaseline(pool: Pool): Promise<void> {
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ('default', 'Default Workspace') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO users (id, email, name) VALUES ('default-owner', 'owner@default.local', 'Default Owner') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ('default', 'default-owner', 'owner') ON CONFLICT DO NOTHING",
  );
}

/**
 * Postgres error codes for TRANSIENT lock contention. A `TRUNCATE ... CASCADE`
 * takes an ACCESS EXCLUSIVE lock; if an in-flight insert (e.g. a not-yet-drained
 * async worker) still holds a lock on `collections`/`documents`, the truncate can
 * deadlock or lose a serialization race. These are safe to retry (issue #105 —
 * belt-and-suspenders on top of `fileParallelism: false`, which already serializes
 * the file-level truncate/FK race).
 */
const TRANSIENT_PG_CODES = new Set(['40P01', '55P03', '40001']);

export async function truncateAll(): Promise<void> {
  const pool = await getPool();
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
      await restoreMigrationBaseline(pool);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (attempt === maxAttempts || code === undefined || !TRANSIENT_PG_CODES.has(code)) {
        throw err;
      }
      // Let the in-flight statement settle, then retry (bounded exponential backoff).
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

export async function closePool(): Promise<void> {
  await releaseLaneLock();
  if (_pool !== undefined) {
    await _pool.end();
    _pool = undefined;
    _verified = false;
  }
}

/**
 * Idempotently (re)seed the `default` workspace + its owner user + membership —
 * mirrors migrations 0003/0004 (which `db:push` does NOT run). REQUIRED before
 * any HTTP integration test: the auth test-helper resolves the Principal to the
 * `default` workspace, and `members-pg.integration.test.ts` truncates the
 * `workspaces` table, so the row must be re-established per test (order-
 * independent) or downstream inserts fail the workspace_id FK.
 */
export async function seedDefaultWorkspace(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ('default', 'Default Workspace') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO users (id, email, name) VALUES ('default-owner', 'owner@default.local', 'Default Owner') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ('default', 'default-owner', 'owner') ON CONFLICT DO NOTHING",
  );
}

/**
 * Helper for tests: { Before each test, truncate; after suite, close. }
 * Mirror of packages/rag pattern.
 */
export function setupCleanDb(hooks: {
  beforeEach: (fn: () => Promise<void>) => void;
  afterAll: (fn: () => Promise<void>) => void;
}): void {
  hooks.beforeEach(async () => {
    await truncateAll();
    // Re-establish the default workspace another suite (members-pg) may have
    // truncated, so the auth helper's default-workspace Principal has a valid
    // workspace_id FK target.
    await seedDefaultWorkspace();
  });
  hooks.afterAll(async () => {
    await closePool();
  });
}
