/**
 * Repository-shape contract: the safe-yaml facade is the ONLY js-yaml importer (issue #128).
 *
 * Defense in depth over the `no-restricted-imports` ban, never a substitute for it (ADR D6).
 * A lint rule is skippable (`--no-verify`) and its config is editable in the same PR that
 * adds the violation it would have caught; a property this load-bearing deserves an
 * assertion that rides with the test suite.
 *
 * It also covers ground the lint pass cannot reach: `packages/api/{scripts,eval,dogfood}`
 * are never handed to eslint by that package's lint script, so for those directories this
 * test is the ONLY guard. `dogfood/` in particular is an active, growing surface.
 *
 * Enumeration uses `node:fs` recursion, copying the house contract-test walker — this
 * package declares no glob library and the plan adds no dependency (parsimony rungs 2/4).
 *
 * This file must never IMPORT js-yaml (the T4.1 ban reaches `tests/` with no exemption).
 * It only matches the module name as a string, and builds the pattern from a constant so
 * it cannot match itself — a self-match would be vacuity of the inverse kind, always red.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const PACKAGES = join(REPO_ROOT, 'packages');

/** The single sanctioned importer. Named once so relocating the facade is a one-line edit. */
const FACADE = 'packages/core/src/domain/yaml/safe-yaml.ts';

/**
 * Built from a constant so this file's own source cannot satisfy the pattern.
 *
 * All four import shapes are covered. The bare side-effect form (`import 'js-yaml';`) is
 * listed explicitly because omitting it was a real hole: the first run of the step-3
 * mutation added exactly that form to a production handler and this test passed anyway.
 * A guard that only catches the import styles you happened to think of is not a boundary.
 */
const MODULE = 'js-yaml';
const IMPORT_RE = new RegExp(
  String.raw`(?:from\s+|require\(\s*|import\(\s*|import\s+)['"]${MODULE}['"]`,
  'u',
);

/**
 * Directories scanned per package. `dogfood` is included deliberately: it is unreachable
 * by every package's lint script, so omitting it would leave the one uncovered directory
 * that this whole slice exists to make impossible.
 */
const SCANNED_DIRS = ['src', 'tests', 'scripts', 'eval', 'dogfood'] as const;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...tsFiles(abs));
    else if (abs.endsWith('.ts')) out.push(abs);
  }
  return out;
}

function scannedFiles(): string[] {
  const out: string[] = [];
  for (const pkg of readdirSync(PACKAGES)) {
    for (const sub of SCANNED_DIRS) {
      const dir = join(PACKAGES, pkg, sub);
      let isDir = false;
      try {
        isDir = statSync(dir).isDirectory();
      } catch {
        continue; // the package simply has no such directory
      }
      if (isDir) out.push(...tsFiles(dir));
    }
  }
  return out;
}

/** Drops `//` and block comments so a commented-out import can never trip the guard. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '');
}

describe('yaml import boundary', () => {
  const files = scannedFiles();

  it('scans a non-trivial slice of the repository', () => {
    // Anti-vacuity: a walker that silently matched nothing would make the assertion below
    // pass against an empty set, which is exactly the failure this slice exists to kill.
    expect(files.length).toBeGreaterThan(50);
  });

  it('finds the safe-yaml facade as the sole js-yaml importer', () => {
    const importers = files
      .filter((file) => IMPORT_RE.test(stripComments(readFileSync(file, 'utf8'))))
      .map((file) => relative(REPO_ROOT, file).split('\\').join('/'))
      .sort();

    // An exact set, never a count threshold: `toBeLessThan(2)` would pass on zero.
    expect(importers).toEqual([FACADE]);
  });
});
