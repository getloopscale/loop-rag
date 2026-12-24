import importPlugin from 'eslint-plugin-import';
import tseslint from 'typescript-eslint';

/**
 * F-arch-7 absorbed: lint script no longer ends with `|| true`. This
 * config mirrors packages/rag/eslint.config.ts so both workspace
 * packages enforce the same hygiene (no-console outside warn-wired
 * server.ts, no-explicit-any, consistent-type-imports, import/order).
 *
 * Test files relax a subset of rules (unused-vars, require-await,
 * unbound-method) so vitest's it.skipIf and similar test idioms don't
 * trigger noise.
 */
export default tseslint.config(
  {
    ignores: ['node_modules/**', 'dist/**', '.claude/**'],
  },
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylistic,
  {
    files: ['src/**/*.ts'],
    plugins: {
      import: importPlugin,
    },
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // server.ts intentionally uses console.warn/log for prod-entry
      // signaling per EC-3; we DOWNGRADE to warn here instead of off
      // so production paths don't accumulate stray console calls.
      'no-console': 'warn',
      'import/no-namespace': 'error',
      'import/order': ['warn', {
        'newlines-between': 'always',
        alphabetize: { order: 'asc' },
      }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', {
        prefer: 'type-imports',
        fixStyle: 'separate-type-imports',
      }],
      // issue #128 — prophylactic: packages/api takes no js-yaml dependency today, and
      // this rule is what keeps it that way. It owns the three document-ingest handlers
      // that reach the frontmatter parser, so it is exactly where a second, unsafe call
      // site would most plausibly be born. No exemption here — the sanctioned facade
      // lives in packages/core.
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'js-yaml',
          message:
            "Import { parseYamlSafely } from looprag core's domain/yaml/safe-yaml.js instead. " +
            'Only that facade may import js-yaml (issue #128, ADR D3/D4) — it omits the `schema` ' +
            'parameter so the unsafe schema cannot be reached.',
        }],
        // `paths` matches the EXACT specifier. `js-yaml/dist/js-yaml.mjs` resolves to the
        // same module, exposes the same `DEFAULT_SCHEMA`, and got past BOTH mechanisms:
        // this one and the contract test (#131). `patterns` closes the subpath; the bare `js-yaml`
        // in the group keeps the exact case covered if the `paths` list changes.
        patterns: [{
          group: ['js-yaml', 'js-yaml/*'],
          message:
            'A js-yaml subpath is the same module through another door. Use the ' +
            'parseYamlSafely facade (issue #128/#131, ADR D3/D4).',
        }],
      }],
    },
  },
  {
    files: ['src/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/unbound-method': 'off',
      // F-arch-pass2-9 absorbed: tests may use `as any` for fake-pool
      // stubs that don't require a real pg.Pool surface.
      '@typescript-eslint/no-explicit-any': 'off',
      'import/order': 'off',
      'import/no-namespace': 'off',
    },
  },
);
