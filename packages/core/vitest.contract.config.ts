import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'tests/unit/**/*.test.ts',
      // issue #128 — without this glob the contract suite is never collected, and
      // `passWithNoTests: true` makes that silence exit 0. A guard that does not run is
      // indistinguishable from one that passes.
      'tests/contract/**/*.test.ts',
      'eval/datasets/v8-scale/**/*.test.ts',
      'eval/run-v8-scale-eval.test.ts',
      'eval/with-llm-timeout.test.ts',
    ],
    passWithNoTests: true,
    typecheck: {
      enabled: true,
      include: ['src/**/*.test-d.ts'],
      tsconfig: './tsconfig.contract.json',
    },
    coverage: {
      enabled: false,
    },
  },
});
