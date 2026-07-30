#!/usr/bin/env node
/**
 * apply-migrations.mjs — aplica as migrations SQL versionadas, na ordem, sobre `LOOPKNOWLEDGE_PG_URI`.
 *
 * POR QUE ISTO EXISTE (looprag#181). O CI de integração montava o schema com `drizzle-kit push`, que
 * deriva do schema TypeScript. Produção e o e2e do loop-console aplicam os **27 arquivos SQL** de
 * `src/infrastructure/db/migrations/` (o compose os monta em `/mig/drizzle` e roda `psql -f` em cada).
 * Duas fontes de schema para o mesmo banco.
 *
 * O que a divergência produziu, medido: `0002_add_text_search.sql` adiciona
 *
 *     ALTER TABLE chunks ADD COLUMN text_search tsvector
 *       GENERATED ALWAYS AS (to_tsvector('english', text)) STORED;
 *
 * uma coluna GERADA que o schema Drizzle não modela — então `push` não a cria, e o
 * `keyword-retriever` (que faz `c.text_search @@ …`) morria com
 * `error: column c.text_search does not exist` (SQLSTATE 42703). O job `integration-live` reprovava
 * desde então; o job `integration` passava porque roda `--filter looprag-api`, e os testes do
 * retriever vivem no pacote `core`, alcançado só pelo `-r`.
 *
 * A correção NÃO foi ensinar o Drizzle a modelar a coluna gerada. Seria remendar um sintoma e manter
 * duas fontes de verdade: a próxima DDL que `push` não expressa (índice parcial, trigger, extensão)
 * reabriria o mesmo buraco em silêncio. Aplicar as MESMAS migrations que produção aplica remove a
 * classe.
 *
 * Uso:  LOOPKNOWLEDGE_PG_URI=postgres://... node scripts/apply-migrations.mjs
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'infrastructure', 'db', 'migrations');

const uri = process.env.LOOPKNOWLEDGE_PG_URI;
if (!uri) {
  console.error('apply-migrations: LOOPKNOWLEDGE_PG_URI não definida — nada contra o que aplicar.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: uri });
await client.connect();

try {
  // Antes de tudo: a extensão. `0000` cria colunas `vector(...)`, então sem ela a primeira migration
  // morre — e o erro (`type "vector" does not exist`) não sugere extensão para quem lê de fora.
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) {
    // Zero migrations é FALHA, não sucesso. Um diretório vazio (bind errado, checkout raso) aplicaria
    // "com êxito" um schema inexistente, e o defeito só apareceria na primeira query — que foi
    // exatamente a forma da falha em loop-console#271.
    console.error(`apply-migrations: NENHUMA migration em ${MIGRATIONS_DIR}`);
    process.exit(1);
  }

  console.log(`apply-migrations: aplicando ${String(files.length)} migrations de ${MIGRATIONS_DIR}`);
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    // Sem transação por arquivo de propósito: várias migrations usam `CREATE INDEX CONCURRENTLY` ou
    // DDL que o Postgres recusa dentro de bloco. Uma falha aborta o processo, e o CI vê o arquivo.
    try {
      await client.query(sql);
      console.log(`  ok  ${file}`);
    } catch (err) {
      console.error(`  ERRO ${file}: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  // Verificação POSITIVA de que o schema saiu com a forma que produção tem. Sem isto, um `push`
  // reintroduzido no lugar deste script voltaria a "passar" e o defeito só reapareceria no teste do
  // retriever — três camadas depois da causa.
  const { rows } = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'chunks' AND column_name = 'text_search'`,
  );
  if (rows.length === 0) {
    console.error('apply-migrations: chunks.text_search AUSENTE após aplicar as migrations — o keyword retriever falharia (#181).');
    process.exit(1);
  }
  console.log('apply-migrations: schema aplicado; chunks.text_search presente.');
} finally {
  await client.end();
}
