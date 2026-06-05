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
