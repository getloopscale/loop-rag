/**
 * SDK connector-registry contract (milestone v9-M0, T1.1 / ADR D2 as revised by EC-1).
 *
 * `@usetheo/rag` publishes `src/**\/*.ts` — source, not a compiled `dist` — and every
 * `exports` `default` condition targets a `.ts` file. Node does not type-strip inside
 * `node_modules`, so a VALUE re-export of `CONNECTOR_PROVIDERS` from core would put an
 * unloadable specifier into this package's emitted `dist/index.js`: BND-1 relocated
 * from `mcp` to `sdk`, not closed.
 *
 * The SDK therefore owns the runtime array locally, bound to core's `ConnectorProvider`
 * union by a two-sided `satisfies`. These tests are the standing guard that the edge
 * stays type-only at runtime while remaining impossible to diverge at compile time.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CONNECTOR_PROVIDERS } from '../../src/index.js';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

interface Manifest {
  readonly description?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

const manifest = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8')) as Manifest;

function listFilesRecursive(dir: string, predicate: (f: string) => boolean): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) found.push(...listFilesRecursive(abs, predicate));
    else if (predicate(entry)) found.push(abs);
  }
  return found;
}

describe('SDK manifest declares what its published artifact actually needs', () => {
  it('declares @usetheo/rag as a runtime dependency, not a devDependency', () => {
    // E5: 10 emitted .d.ts files type-import 8 `@usetheo/rag/contract/*` subpaths while
    // the manifest declared `"dependencies": {}` — measured as 10 x TS2307 in a real consumer.
    expect(manifest.dependencies?.['@usetheo/rag']).toBeDefined();
    expect(manifest.devDependencies?.['@usetheo/rag']).toBeUndefined();
  });

  it('does not claim zero runtime dependencies once it has one', () => {
    // A manifest that lies is the exact defect class this milestone closes.
    expect(manifest.description ?? '').not.toMatch(/zero runtime dependencies/iu);
  });
});

describe('SDK exposes the connector registry as a value', () => {
  it('value-exports CONNECTOR_PROVIDERS', () => {
    expect(Array.isArray(CONNECTOR_PROVIDERS)).toBe(true);
    expect(CONNECTOR_PROVIDERS).toContain('google-drive');
    expect(CONNECTOR_PROVIDERS).toContain('slack');
  });

  it('emits no core specifier into the built JavaScript (EC-1)', () => {
    // THE guard for D2's correction: if someone converts the local array back into a
    // value re-export, dist/index.js starts naming a `.ts`-resolving specifier and the
    // published SDK becomes unloadable. Build here rather than trusting a stale dist.
    execFileSync('npx', ['tsc', '-p', 'tsconfig.build.json'], { cwd: PKG_ROOT, stdio: 'pipe' });

    const emitted = listFilesRecursive(join(PKG_ROOT, 'dist'), (f) => f.endsWith('.js'));
    expect(emitted.length).toBeGreaterThan(0);

    const offenders = emitted.filter((file) => /['"]@usetheo\/rag(\/|['"])/u.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
