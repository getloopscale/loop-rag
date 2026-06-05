/**
 * Node entry point for `@usetheo/rag-api`. Boots the Hono app via
 * `@hono/node-server`, listens on PORT (default 8787), and logs the
 * resolved address. Mirrors theo-memory's runner shape.
 *
 * R4.1.2 (EC-3 absorbed): when `THEORAG_PG_URI` is exported, this
 * entry point builds a `pg.Pool` and injects it into `createApp({pool})`
 * so collections persist to Postgres. Without the env var, the
 * in-memory fallback is used and a warning is logged so operators
 * notice that data will NOT survive restart.
 *
 * SIGTERM/SIGINT handlers close the server and end the pool (if any)
 * so containers shut down cleanly.
 */
import { serve } from '@hono/node-server';
import { Pool } from 'pg';

import { createApp } from './server/app.js';

const port = Number(process.env['PORT'] ?? 8787);
const pgUri = process.env['THEORAG_PG_URI'];
const pool = pgUri === undefined ? undefined : new Pool({ connectionString: pgUri });

if (pool === undefined) {
  // eslint-disable-next-line no-console
  console.warn(
    '[@usetheo/rag-api] THEORAG_PG_URI not set — using in-memory store (data will NOT persist across restarts).',
  );
}

const app = createApp(pool === undefined ? {} : { pool });

const server = serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
  // eslint-disable-next-line no-console
  console.log(`@usetheo/rag-api listening on http://127.0.0.1:${actualPort}`);
});

async function shutdown(signal: string): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(`[@usetheo/rag-api] received ${signal}; shutting down...`);
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
  if (pool !== undefined) {
    await pool.end();
  }
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
