import { describe } from 'vitest';

/**
 * Issue #73 — fail-loud guard for the integration lane. When a lane declares
 * itself the integration lane (`REQUIRE_INTEGRATION` truthy) but no
 * `LOOPKNOWLEDGE_PG_URI` is reachable, refuse to silently skip: throw so the build is
 * RED instead of green-with-105-skipped-tests (which would neutralize the
 * #60/#61 tenant-isolation regression guards in CI). Default (flag unset) keeps
 * the skip behavior so local dev + the unit/contract lane run without a DB.
 * Takes an injected `env` so it is unit-testable without mutating `process.env`.
 */
export function assertIntegrationDbAvailable(env: Record<string, string | undefined>): void {
  const required =
    env['REQUIRE_INTEGRATION'] !== undefined &&
    env['REQUIRE_INTEGRATION'] !== '' &&
    env['REQUIRE_INTEGRATION'] !== 'false';
  if (required && (env['LOOPKNOWLEDGE_PG_URI'] === undefined || env['LOOPKNOWLEDGE_PG_URI'] === '')) {
    throw new Error(
      'REQUIRE_INTEGRATION is set but LOOPKNOWLEDGE_PG_URI is missing — refusing to silently ' +
        'skip the integration suite in a required lane (issue #73). Provision the pgvector ' +
        'service and export LOOPKNOWLEDGE_PG_URI.',
    );
  }
}

// Fail loud at module load if the required lane has no DB (before any suite skips).
assertIntegrationDbAvailable(typeof process !== 'undefined' ? process.env : {});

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
