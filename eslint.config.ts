import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      '.claude/**',
    ],
  },
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylistic,
  {
    files: ['packages/*/src/**/*.ts', 'packages/*/eval/**/*.ts', 'packages/*/scripts/**/*.ts'],
    plugins: {
      import: importPlugin,
    },
    languageOptions: {
      parserOptions: {
        // The project service picks the tsconfig nearest to each linted file, so a package's
        // lint builds only its own program. The previous `project` glob made every package's
        // lint build the programs of the whole workspace (2.4 GB peak for packages/contract,
        // heap OOM in publish-npm, #317).
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-console': 'error',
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
      // issue #128 — YAML may only be parsed through the schema-less facade, whose
      // signature makes the unsafe schema inexpressible. A direct js-yaml import
      // re-opens `DEFAULT_SCHEMA` / bare `load()` on attacker-influenceable tenant
      // frontmatter. Deliberately NOT relaxed for tests (see the block below).
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'js-yaml',
          message:
            "Import { parseYamlSafely } from 'packages/core/src/domain/yaml/safe-yaml.js' instead. " +
            'Only that facade may import js-yaml (issue #128, ADR D3/D4) — it omits the `schema` ' +
            'parameter so the unsafe schema cannot be reached. Need a different schema? Edit the ' +
            'facade and its lint exemption deliberately; do not add a second importer.',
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
    },
  },
  {
    // The ONE exemption, repo-wide: the facade is the sanctioned js-yaml importer.
    // Central, enumerable and diff-visible by design — inline `eslint-disable` for this
    // rule is forbidden, because nothing enforces a justification on an inline comment.
    // Flat-config ordering matters: this block MUST stay AFTER the block that installs
    // the rule, since later entries win for overlapping `files:`.
    files: ['packages/core/src/domain/yaml/safe-yaml.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    files: ['packages/*/src/**/*.test*.ts', 'packages/*/scripts/**/*.test*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/unbound-method': 'off',
      'import/order': 'off',
      'import/no-namespace': 'off',
    },
  },
);
