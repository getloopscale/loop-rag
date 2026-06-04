import { defineConfig } from 'vitest/config';

/**
 * E2E tests target `tests/e2e/**` for subprocess + transport-boundary
 * scenarios. Requires `npm run build` to have run first (wired via
 * `pretest:e2e` script in package.json). Gated by LOOPKNOWLEDGE_PG_URI.
 */
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globals: false,
    fileParallelism: false,
  },
});
