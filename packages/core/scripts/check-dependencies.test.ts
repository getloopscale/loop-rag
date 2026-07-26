import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DependencyCheckError,
  checkDependencies,
  classify,
  packageNameOf,
  runCli,
  type Issue,
} from './check-dependencies.js';

/**
 * Fixture workspace builder. Each test gets a throwaway workspace under os.tmpdir()
 * shaped like the real repo (root manifest with a `workspaces` glob + packages/*).
 */
interface FixturePackage {
  readonly name: string;
  readonly manifest: Record<string, unknown>;
  /** relative path (inside the package dir) -> file contents */
  readonly files: Record<string, string>;
}

const scratches: string[] = [];

function makeWorkspace(packages: readonly FixturePackage[]): string {
  const root = mkdtempSync(join(tmpdir(), 'deps-check-'));
  scratches.push(root);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'fixture-root', private: true, workspaces: ['packages/*'] }),
  );
  for (const pkg of packages) {
    const dir = join(root, 'packages', pkg.name.replace(/^@[^/]+\//u, ''));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: pkg.name, version: '1.0.0', files: ['src'], ...pkg.manifest }),
    );
    for (const [rel, contents] of Object.entries(pkg.files)) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, contents);
    }
  }
  return root;
}

/** Single-package workspace — the shape most classification tests need. */
function oneShippedFile(manifest: Record<string, unknown>, source: string): Issue[] {
  return checkDependencies(makeWorkspace([{ name: 'solo', manifest, files: { 'src/a.ts': source } }]));
}

afterEach(() => {
  while (scratches.length > 0) {
    const dir = scratches.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('classification — dev vs prod', () => {
  it('classifies a value import from devDependencies as DevOnly', () => {
    // Arrange / Act
    const issues = oneShippedFile({ devDependencies: { lodash: '^4' } }, "import _ from 'lodash';\n");

    // Assert
    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('DevOnly');
    expect(issues[0]?.typeOnly).toBe(false);
    expect(issues[0]?.specifier).toBe('lodash');
  });

  it('classifies a type-only import from devDependencies as DevOnly', () => {
    const issues = oneShippedFile(
      { devDependencies: { lodash: '^4' } },
      "import type { X } from 'lodash';\nexport type Y = X;\n",
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('DevOnly');
    expect(issues[0]?.typeOnly).toBe(true);
  });

  it('accepts a value import declared in dependencies', () => {
    expect(oneShippedFile({ dependencies: { lodash: '^4' } }, "import _ from 'lodash';\n")).toHaveLength(0);
  });

  it('accepts a value import declared in peerDependencies', () => {
    expect(oneShippedFile({ peerDependencies: { lodash: '^4' } }, "import _ from 'lodash';\n")).toHaveLength(0);
  });

  it('flags a value import from optionalDependencies as DevOnly', () => {
    const issues = oneShippedFile({ optionalDependencies: { openai: '^6' } }, "import OpenAI from 'openai';\n");

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('DevOnly');
  });

  it('accepts a type-only import from optionalDependencies', () => {
    const issues = oneShippedFile(
      { optionalDependencies: { openai: '^6' } },
      "import type { ClientOptions } from 'openai';\nexport type O = ClientOptions;\n",
    );

    expect(issues).toHaveLength(0);
  });

  it('classifies an undeclared specifier as Missing', () => {
    const issues = oneShippedFile({}, "import x from 'nowhere';\n");

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('Missing');
  });

  it('classifies an undeclared type-only specifier as MissingTypes', () => {
    const issues = oneShippedFile({}, "import type { X } from 'nowhere';\nexport type Y = X;\n");

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('MissingTypes');
  });
});

describe('specifier resolution', () => {
  it('resolves a subpath specifier to its package name', () => {
    const issues = oneShippedFile(
      { devDependencies: { '@scope/pkg': '^1' } },
      "import { A } from '@scope/pkg/deep/path';\nexport const a = A;\n",
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.specifier).toBe('@scope/pkg');
  });

  it('ignores node builtins and relative specifiers', () => {
    const issues = oneShippedFile(
      {},
      "import fs from 'node:fs';\nimport path from 'path';\nimport { s } from './sibling.js';\nexport const v = [fs, path, s];\n",
    );

    expect(issues).toHaveLength(0);
  });

  it('maps a scoped package to its mangled @types name', () => {
    expect(packageNameOf('@usetheo/rag/contract/connector')).toBe('@usetheo/rag');
    expect(packageNameOf('lodash/fp')).toBe('lodash');
    expect(packageNameOf('openai')).toBe('openai');
  });
});

describe('@types-backed type imports (EC-2)', () => {
  it('accepts a type-only import satisfied by an @types package', () => {
    const issues = oneShippedFile(
      { dependencies: { '@types/hast': '^3' } },
      "import type { Root } from 'hast';\nexport type R = Root;\n",
    );

    expect(issues).toHaveLength(0);
  });

  it('flags a value import that only has an @types package', () => {
    const issues = oneShippedFile(
      { dependencies: { '@types/hast': '^3' } },
      "import { parse } from 'hast';\nexport const p = parse;\n",
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('Missing');
  });
});

describe('re-export declarations (EC-5)', () => {
  it('classifies a re-export from a devDependency as DevOnly', () => {
    const issues = oneShippedFile({ devDependencies: { lodash: '^4' } }, "export { x } from 'lodash';\n");

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('DevOnly');
    expect(issues[0]?.typeOnly).toBe(false);
  });

  it('classifies `export type { … } from` as type-only', () => {
    const issues = oneShippedFile({ devDependencies: { lodash: '^4' } }, "export type { X } from 'lodash';\n");

    expect(issues).toHaveLength(1);
    expect(issues[0]?.typeOnly).toBe(true);
  });
});

describe('dynamic specifiers the top-level walk cannot see', () => {
  it('detects a bare specifier inside await import()', () => {
    const issues = oneShippedFile(
      {},
      "export async function f(): Promise<unknown> { return await import('nowhere'); }\n",
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('Missing');
    expect(issues[0]?.specifier).toBe('nowhere');
  });

  it('treats the first string-literal argument of loadOptionalModule as a specifier (EC-6)', () => {
    const issues = oneShippedFile(
      {},
      "declare function loadOptionalModule(s: string, c: string): Promise<unknown>;\nexport const p = loadOptionalModule('nowhere', 'cap');\n",
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe('Missing');
    expect(issues[0]?.specifier).toBe('nowhere');
  });

  it('accepts a dynamic import satisfied by optionalDependencies', () => {
    const issues = oneShippedFile(
      { optionalDependencies: { openai: '^6' } },
      "export async function f(): Promise<unknown> { return await import('openai'); }\n",
    );

    expect(issues).toHaveLength(0);
  });
});

describe('audit scope', () => {
  it('excludes private packages from the audit', () => {
    const root = makeWorkspace([
      {
        name: 'secret',
        manifest: { private: true, devDependencies: { lodash: '^4' } },
        files: { 'src/a.ts': "import _ from 'lodash';\n" },
      },
    ]);

    expect(checkDependencies(root)).toHaveLength(0);
  });

  it('excludes test files from the audit', () => {
    const root = makeWorkspace([
      {
        name: 'solo',
        manifest: { devDependencies: { vitest: '^4' } },
        files: {
          'src/a.test.ts': "import { it } from 'vitest';\nit('x', () => undefined);\n",
          'src/__tests__/b.ts': "import { it } from 'vitest';\nexport const t = it;\n",
        },
      },
    ]);

    expect(checkDependencies(root)).toHaveLength(0);
  });

  it('reports every site of a repeated specifier under one issue', () => {
    const source = "import _ from 'lodash';\nexport const v = _;\n";
    const root = makeWorkspace([
      {
        name: 'solo',
        manifest: { devDependencies: { lodash: '^4' } },
        files: { 'src/a.ts': source, 'src/b.ts': source, 'src/nested/c.ts': source },
      },
    ]);

    const issues = checkDependencies(root);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.sites).toHaveLength(3);
    expect(issues[0]?.sites.every((s) => s.line === 1)).toBe(true);
  });
});

describe('cli contract', () => {
  it('exits 1 when issues exist and 0 when clean', () => {
    const dirty = makeWorkspace([
      { name: 'solo', manifest: { devDependencies: { lodash: '^4' } }, files: { 'src/a.ts': "import _ from 'lodash';\n" } },
    ]);
    const clean = makeWorkspace([
      { name: 'solo', manifest: { dependencies: { lodash: '^4' } }, files: { 'src/a.ts': "import _ from 'lodash';\n" } },
    ]);
    const lines: string[] = [];

    expect(runCli(dirty, (l) => lines.push(l))).toBe(1);
    expect(runCli(clean, (l) => lines.push(l))).toBe(0);
    expect(lines.join('\n')).toContain('src/a.ts:1');
    expect(lines.join('\n')).toContain('DevOnly');
  });

  it('fails loudly on an unparseable source file, never skipping it silently', () => {
    const root = makeWorkspace([
      { name: 'solo', manifest: {}, files: { 'src/broken.ts': 'import { from "x";\nconst = ;\n' } },
    ]);

    expect(() => checkDependencies(root)).toThrowError(DependencyCheckError);
    expect(() => checkDependencies(root)).toThrowError(/src\/broken\.ts/u);
  });
});

describe('classify() as a pure unit', () => {
  it('prefers dependencies over every other block', () => {
    expect(
      classify('m', { typeOnly: false, dynamic: false }, { dependencies: { m: '1' }, devDependencies: { m: '1' } }),
    ).toBeNull();
  });

  it('reports DevOnly for a value import backed only by devDependencies', () => {
    expect(classify('m', { typeOnly: false, dynamic: false }, { devDependencies: { m: '1' } })).toBe('DevOnly');
  });
});
