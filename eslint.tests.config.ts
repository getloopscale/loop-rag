/**
 * Dedicated ESLint config for test suites under `tests/` (contract + integration).
 *
 * Applied via a separate `eslint -c eslint.tests.config.ts 'tests/**'` pass in
 * each package's lint script. It deliberately uses the NON-type-checked rule
 * sets only: under a pnpm-filter run (cwd = package) the typed-parser project
 * resolver does not reliably reach `tests/`, and folding a type-aware override
 * for `tests/` into the main `eslint.config.ts` did not scope correctly in this
 * monorepo layout. Type safety of tests is covered by `typecheck`
 * (tsc -p tsconfig.json includes tests/); this pass adds syntax + style linting
 * that the main config previously skipped entirely for tests/.
 */
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';

export default tseslint.config(
  {
    ignores: ['node_modules/**', 'dist/**'],
  },
  ...tseslint.configs.recommended,
  ...tseslint.configs.stylistic,
  {
    files: ['**/*.ts'],
    plugins: {
      import: importPlugin,
    },
    rules: {
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      // Test ergonomics — mirror the co-located unit-test relaxations.
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      'import/no-namespace': 'off',
    },
  },
);
