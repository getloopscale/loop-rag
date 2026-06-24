import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Pairing convention per rules/testing.md § 5: unit tests co-located
    // (`<name>.test.ts`); contract tests under `tests/contract/`.
    include: ['src/**/*.test.ts', 'tests/contract/**/*.contract.test.ts'],
    environment: 'node',
    reporters: 'default',
    passWithNoTests: true,
  },
});
