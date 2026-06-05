import { defineConfig } from 'vitest/config';

/**
 * Integration tests run looprag-api against a real Postgres +
 * pgvector container (docker-compose `pgvector` service). Tests are
 * gated by `LOOPKNOWLEDGE_PG_URI`: when absent, suites SKIP via
 * `describe.skipIf` at the file level. Mirror of
 * packages/rag/vitest.integration.config.ts.
 *
 * `fileParallelism: false` because integration tests share the same
 * database and TRUNCATE/FK operations race when parallel.
 */
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globals: false,
    fileParallelism: false,
    coverage: {
      enabled: false,
    },
  },
});
