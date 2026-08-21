import { cpus } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Default is os.availableParallelism(): one fork per core, each booting a full
    // test environment. Capping leaves headroom for the host, and costs no wall-clock
    // because the gain above this point was already noise when measured.
    maxWorkers: Math.max(2, cpus().length - 4),
    // Pairing convention per rules/testing.md § 5: unit tests co-located
    // (`<name>.test.ts`); contract tests under `tests/contract/`.
    include: ['src/**/*.test.ts', 'tests/contract/**/*.contract.test.ts'],
    environment: 'node',
    reporters: 'default',
    passWithNoTests: true,
  },
});
