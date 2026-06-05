import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Pairing convention per rules/testing.md § 5: unit tests live
    // co-located with their source file (`<name>.test.ts`); contract
    // tests live under `tests/contract/`. Both run via `pnpm test`.
    include: ['tests/contract/**/*.contract.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    reporters: 'default',
    passWithNoTests: true,
  },
});
