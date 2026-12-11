/**
 * Configuration contract: the type-aware lint of each package builds only that package's
 * TypeScript program (issue #317, earlier symptom in #234).
 *
 * The root `eslint.config.ts` used `parserOptions.project` with a glob over every package's
 * tsconfig. In ESLint's single-run (CLI) mode typescript-eslint creates every listed program
 * up front, so linting the 54 files of `packages/contract` also built the programs of core,
 * api, mcp and sdk: 2.4 GB peak RSS, and a heap OOM (exit 134) under Node's default heap in
 * the `publish-npm` quality gate. `projectService` asks TypeScript for the tsconfig nearest to
 * each linted file instead, so a package's lint pays only for its own program.
 *
 * The assertion reads the configuration ESLint resolves for a real source file of each package
 * that the root config serves (`packages/api` has its own config, scoped to its own tsconfig).
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const ROOT_CONFIG_SOURCES = [
  'packages/contract/src/index.ts',
  'packages/core/src/index.ts',
  'packages/mcp/src/index.ts',
  'packages/sdk/src/index.ts',
];

interface TypedParserOptions {
  project?: unknown;
  projectService?: unknown;
}

describe('root eslint config: type-aware parser scope', () => {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: join(REPO_ROOT, 'eslint.config.ts'),
  });

  it.each(ROOT_CONFIG_SOURCES)('%s resolves its program through the project service', async (source) => {
    const config = (await eslint.calculateConfigForFile(join(REPO_ROOT, source))) as {
      languageOptions?: { parserOptions?: TypedParserOptions };
    } | undefined;

    const parserOptions = config?.languageOptions?.parserOptions;
    expect(parserOptions, `no parser options resolved for ${source}`).toBeDefined();
    expect(parserOptions?.projectService).toBeTruthy();
    expect(parserOptions?.project).toBeUndefined();
  });
});
