import { defineConfig } from 'vitest/config';

/**
 * Dogfood-run orchestration tests — exercise the runner with stub scenarios
 * (no real OpenAI, no real Postgres). Separate from the contract suite
 * (`tests/contract/`) because dogfood tests live alongside the runner at
 * `dogfood/` per plan T3.1 file layout (EC-4 absorbed).
 *
 * The real end-to-end exercise (real OpenAI + real Postgres + real scenarios)
 * happens via `pnpm --filter @usetheo/rag-api dogfood-run`, NOT via this
 * vitest config.
 */
export default defineConfig({
  test: {
    include: ['dogfood/**/*.test.ts'],
    environment: 'node',
    reporters: 'default',
    testTimeout: 10_000,
    hookTimeout: 10_000,
    passWithNoTests: true,
  },
});
