import { describe } from 'vitest';

/**
 * Integration suite gate: tests SKIP when `LOOPKNOWLEDGE_PG_URI` is not set.
 * Allows the contract suite to run in CI/dev without a Postgres available.
 * Mirror of packages/rag/tests/integration/_helpers/env.ts.
 */
const hasDb = typeof process !== 'undefined' && Boolean(process.env?.['LOOPKNOWLEDGE_PG_URI']);

export const describeIntegration = describe.skipIf(!hasDb);

export function requireDbUrl(): string {
  const url = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!url) {
    throw new Error(
      'LOOPKNOWLEDGE_PG_URI is not set. Start docker-compose pgvector and export the connection string.',
    );
  }
  return url;
}
