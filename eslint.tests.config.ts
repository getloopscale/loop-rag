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
      // issue #128 — the ban reaches `tests/` too, and there is NO exemption here.
      // This is deliberate and diverges from the surrounding relax-for-tests convention:
      // the one mechanical YAML-safety ban found in the surveyed corpus exempted its test
      // directory, and the corpus's only surviving unsafe YAML call then lived exactly
      // inside that exemption. A ban with a test-shaped hole is the hole (ADR D4).
      // The main config does not reach `tests/` in this layout, so omitting the rule here
      // would leave every `packages/*/tests/**` file unguarded.
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'js-yaml',
          message:
            "Import { parseYamlSafely } from looprag-core's domain/yaml/safe-yaml.js instead. " +
            'Only that facade may import js-yaml (issue #128, ADR D3/D4). Tests are NOT exempt: ' +
            'a test-directory carve-out is precisely how this class of guardrail fails.',
        }],
        // `paths` matches the EXACT specifier. `js-yaml/dist/js-yaml.mjs` resolves to the
        // same module, exposes the same `DEFAULT_SCHEMA`, and went through BOTH mechanisms,
        // this one and the contract test (#131). `patterns` closes the subpath; the bare `js-yaml`
        // in the group keeps the exact case covered should the `paths` list change.
        patterns: [{
          group: ['js-yaml', 'js-yaml/*'],
          message:
            'A js-yaml subpath is the same module through another door. Use the ' +
            'parseYamlSafely facade (issue #128/#131, ADR D3/D4).',
        }],
      }],
      // Test ergonomics — mirror the co-located unit-test relaxations.
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      'import/no-namespace': 'off',
    },
  },
);
