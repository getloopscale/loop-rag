/**
 * A throwaway database with the two roles of a deployment. The other integration files connect as a
 * superuser, whom the row security of PostgreSQL never binds, so they cannot test it.
 */
import { tenantScopedPool } from 'looprag-core/tenant-isolation';
import pg from 'pg';

import { runMigrate } from '../../../src/migrate.js';

import { requireDbUrl } from './env.js';

const SILENT = { info: () => undefined, warn: () => undefined, error: () => undefined };

export interface RolesDatabase {
  /** As the owner of the tables. */
  readonly owner: pg.Pool;
  /** As the worker, in every workspace. */
  readonly worker: pg.Pool;
  /** As the API, in the workspace and for the person of the request. */
  readonly api: pg.Pool;
  /** The role of the API, for a statement that the pool would not send. */
  readonly apiRole: string;
  drop(): Promise<void>;
}

export async function createRolesDatabase(name: string): Promise<RolesDatabase> {
  const admin = new pg.Client({ connectionString: requireDbUrl() });
  await admin.connect();
  const database = `${name}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const logins = { worker: `${database}_worker`, api: `${database}_api` };
  // Roles are of the whole server, and another file or a developer may have made this one.
  const makesWorker = (await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker'`)).rowCount === 0;
  if (makesWorker) await admin.query('CREATE ROLE rag_worker NOLOGIN NOSUPERUSER NOBYPASSRLS');
  await admin.query(`CREATE DATABASE ${database}`);
  await admin.query(`CREATE ROLE ${logins.worker} LOGIN PASSWORD 'test' NOSUPERUSER NOBYPASSRLS IN ROLE rag_worker`);
  await admin.query(`CREATE ROLE ${logins.api} LOGIN PASSWORD 'test' NOSUPERUSER NOBYPASSRLS`);

  const poolAs = (user?: string): pg.Pool => {
    const url = new URL(requireDbUrl());
    url.pathname = `/${database}`;
    if (user !== undefined) [url.username, url.password] = [user, 'test'];
    const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    // Dropping the database ends what is still open.
    pool.on('error', () => undefined);
    return pool;
  };
  const owner = poolAs();
  const migrateUrl = new URL(requireDbUrl());
  migrateUrl.pathname = `/${database}`;
  await runMigrate({ LOOPRAG_MIGRATE_PG_URI: migrateUrl.toString() }, [], SILENT);
  await owner.query(`GRANT USAGE ON SCHEMA public TO ${logins.api}`);
  await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${logins.api}`);
  await owner.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${logins.api}`);
  const worker = poolAs(logins.worker);
  const api = poolAs(logins.api);

  return {
    owner,
    worker,
    api: tenantScopedPool(api),
    apiRole: logins.api,
    async drop() {
      await Promise.all([owner, worker, api].map((pool) => pool.end()));
      await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
      await admin.query(`DROP ROLE ${logins.worker}, ${logins.api}`);
      if (makesWorker) await admin.query('DROP ROLE rag_worker');
      await admin.end();
    },
  };
}
