/**
 * `migrate` — brings a looprag database to the version this image ships (loopscale#474).
 *
 * Built to run before the server and the worker on every deploy, typically as a
 * Kubernetes init container:
 *
 *     node_modules/.bin/tsx src/migrate.ts                     (working dir /app/packages/api)
 *     node_modules/.bin/tsx src/migrate.ts --baseline <tag>    (once, to adopt a legacy DB)
 *
 * It connects as the SCHEMA OWNER, read from `LOOPKNOWLEDGE_MIGRATE_PG_URI` (falling back to
 * `LOOPKNOWLEDGE_PG_URI` where one role does everything, as in local development), and runs,
 * under one advisory lock:
 *
 *   1. the SQL migrations, tracked and each in its own transaction (`looprag/migrator`);
 *   2. pg-boss's own schema and the application queues — the request role holds no DDL,
 *      so it can use the queues but could never create them;
 *   3. the grants for `rag_app` and `rag_worker`, reconciled on every run.
 *
 * Up to date, it changes nothing and exits 0. Any failure exits 1 with a structured
 * record on stdout naming what failed — the failing migration, when there is one.
 */
import {
  MigrationFailedError,
  baselineSchema,
  migrateSchema,
  reconcileRoleGrants,
  withMigrationLock,
} from 'looprag/migrator';
import pg from 'pg';
import PgBoss from 'pg-boss';

import { ensureQueues } from './server/queue/queue.js';
import { createJsonLogger, type Logger } from './server/shared/logger.js';
import { redactUri } from './server.js';

export const MIGRATE_PG_URI_VARIABLE = 'LOOPKNOWLEDGE_MIGRATE_PG_URI';
const FALLBACK_PG_URI_VARIABLE = 'LOOPKNOWLEDGE_PG_URI';
/** Schemas the request and worker roles read and write. */
const GRANTED_SCHEMAS = ['public', 'pgboss'] as const;

export type MigrateCommand = { readonly kind: 'migrate' } | { readonly kind: 'baseline'; readonly through: string };

/** Parses argv (after the script path). Throws on anything it does not recognise. */
export function parseMigrateArgs(args: readonly string[]): MigrateCommand {
  if (args.length === 0) return { kind: 'migrate' };
  if (args[0] === '--baseline' && args.length === 2 && args[1] !== undefined && args[1] !== '') {
    return { kind: 'baseline', through: args[1] };
  }
  throw new Error(
    `unrecognised arguments: ${args.join(' ')}. Usage: migrate [--baseline <migration tag>]`,
  );
}

/** The owner connection string, and which variable supplied it. */
export function resolveMigrateUri(
  env: NodeJS.ProcessEnv,
): { readonly uri: string; readonly variable: string } {
  for (const variable of [MIGRATE_PG_URI_VARIABLE, FALLBACK_PG_URI_VARIABLE]) {
    const uri = env[variable];
    if (uri !== undefined && uri !== '') {
      if (!/^postgres(ql)?:\/\//.test(uri)) {
        throw new Error(`${variable} is not a postgres:// or postgresql:// connection string`);
      }
      return { uri, variable };
    }
  }
  throw new Error(
    `${MIGRATE_PG_URI_VARIABLE} is not set (nor ${FALLBACK_PG_URI_VARIABLE}): migrate needs the ` +
      'schema owner connection string.',
  );
}

async function installQueues(uri: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: uri,
    application_name: 'looprag-api:migrate',
    supervise: false,
    schedule: false,
  });
  await boss.start();
  try {
    await ensureQueues(boss);
  } finally {
    await boss.stop({ graceful: false, wait: true });
  }
}

export async function runMigrate(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  logger: Logger,
): Promise<void> {
  const command = parseMigrateArgs(args);
  const { uri, variable } = resolveMigrateUri(env);
  const client = new pg.Client({
    connectionString: uri,
    application_name: 'looprag-api:migrate',
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  try {
    await withMigrationLock(client, async () => {
      if (command.kind === 'baseline') {
        const { recorded } = await baselineSchema(client, command.through);
        logger.info({ recorded, through: command.through }, 'baseline recorded; run migrate to apply what is newer');
        return;
      }
      const { applied, alreadyApplied } = await migrateSchema(client);
      logger.info({ applied, alreadyApplied, connection: variable }, 'schema migrations applied');
      await installQueues(uri);
      logger.info({ schema: 'pgboss' }, 'queue schema and application queues installed');
      const grants = await reconcileRoleGrants(client, { schemas: GRANTED_SCHEMAS });
      if (grants.missingRoles.length > 0) {
        logger.warn(
          { missingRoles: grants.missingRoles },
          'roles absent: nothing granted to them yet. Create them (NOSUPERUSER NOBYPASSRLS) and ' +
            'the next migrate run grants them; the server and worker refuse to boot without them.',
        );
      }
      logger.info(
        { createdWorkerPolicies: grants.createdWorkerPolicies, missingRoles: grants.missingRoles },
        'role grants reconciled',
      );
    });
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const logger = createJsonLogger();
  runMigrate(process.env, process.argv.slice(2), logger).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    const fields: Record<string, unknown> = { err: redactUri(detail) };
    if (error instanceof MigrationFailedError) fields['migration'] = error.migration;
    logger.error(fields, `migrate failed: ${redactUri(detail)}`);
    // Not process.exit(): stdout on a pipe is asynchronous, and the record above is the
    // only thing an operator reading the init container's log will see (ADR 0008 D3).
    process.exitCode = 1;
  });
}
