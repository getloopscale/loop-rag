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
 * Built from a constant so that this file's own source does not satisfy the
 * pattern, COMMENTS included. Writing the literal specifier anywhere
 * in this file makes the guard accuse itself, and that is what happened twice while
 * hardening it (#131): once in the fixtures, once in a docblock that gave an import example.
 *
 * WHAT THE GUARD COVERS, declared honestly. The previous version said "all four import
 * shapes are covered" and decision D3 of the #128 plan said "unreachable by construction". It did
 * not hold: `createRequire` with a renamed binding, `import` glued to the quote and a subpath went
 * through BOTH mechanisms, and the first was EXPLOITABLE: it reopened DEFAULT_SCHEMA, the vector of
 * GHSA-52cp-r559-cp3m.
 *
 * Today the guard covers: `from`, side-effect, dynamic, `require(` including renamed
 * bindings, with or without a space, with or without a subpath. What it does NOT cover, and cannot:
 * loading by a string built at runtime (`require(['js','yaml'].join('-'))`) or by a
 * variable. That would require flow analysis, not pattern matching. The guard blocks
 * the forms WRITABLE by someone not trying to get around it, and an accidental regression is the
 * risk it exists to cover.
 */
const MODULE = 'js-yaml';
const IMPORT_RE = new RegExp(
  // `require\w*\(` and not `require\(`: a renamed binding (`require_`, `require2`) via
  //   `createRequire` escaped the literal: the EXPLOITABLE evasion of #131, which reopened
  //   DEFAULT_SCHEMA without failing lint, test, typecheck or runtime.
  // `\s*` and not `\s+`: `import` glued to the quote is valid JS and got through by one character.
  // optional subpath: today blocked by the `exports` map of a THIRD-PARTY package, and the
  //   guard cannot depend on that.
  String.raw`(?:from\s*|require\w*\(\s*|import\(\s*|import\s*)['"]${MODULE}(?:/[^'"]*)?['"]`,
  'u',
);

/**
 * Directories scanned per package. `dogfood` is included deliberately: it is unreachable
 * by every package's lint script, so omitting it would leave the one uncovered directory
 * that this whole slice exists to make impossible.
 */
const DENIED = new Set([
  'node_modules',
  'dist',
  '.git',
  'coverage',
  '.pnpm-store',
  'references', // .claude/knowledge-base/references: third-party study code
]);

/** `.ts` alone left out `.mts`, `.cts`, `.js`, `.mjs` and `.tsx`. */
const MODULE_FILE = /\.(?:m|c)?[jt]sx?$/u;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (DENIED.has(entry) || entry.startsWith('.pnpm')) continue;
    const abs = join(dir, entry);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // a broken symlink does not bring the guard down
    }
    if (st.isDirectory()) out.push(...tsFiles(abs));
    else if (MODULE_FILE.test(abs)) out.push(abs);
  }
  return out;
}

/**
 * DENYLIST from the ROOT, not an allowlist of subdirectories (#131, evasion D).
 *
 * The allowlist `['src','tests','scripts','eval','dogfood']` rooted at `packages/` failed
 * OPEN: it left out each package's `vitest.*.config.ts` and `eslint.config.ts`,
 * the repo root configs and ANY new directory. An allowlist protects what someone
 * remembered to list; a denylist protects everything but what was decided to exclude, and only the
 * second posture is fail-closed, which is the posture of the rest of this slice.
 */
function scannedFiles(): string[] {
  return tsFiles(REPO_ROOT);
}

/**
 * NO LONGER removes comments, and the removal was the hole (#131, evasion B).
 *
 * `stripComments` was a regex, not a lexer: a `//` INSIDE a string (`'https://x'`)
 * truncated the rest of the line and the import vanished. Symmetrically, a `/*` inside a string
 * swallowed up to the next closing. Measured in the issue: a real `import()` on the same line as
 * a URL went through the whole guard.
 *
 * The trade is deliberate and asymmetric: the cost of a false POSITIVE is a commented import
 * that fails the test, and a commented import of the module deserves to fail anyway,
 * because it is an invitation for someone to uncomment it. The cost of a false NEGATIVE is the unsafe
 * parse in production. Writing a JS lexer here would be reimplementing the parser (Rule 9)
 * to buy the wrong side of that trade.
 */
function stripComments(source: string): string {
  return source;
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

/**
 * #131: EVASION MATRIX. Each row is an import form that went through BOTH
 * mechanisms (lint + this guard) and was reproduced with real output in the issue.
 *
 * The previous docblock claimed that "all four import shapes are covered" and ADR D3 said
 * the property held "BY CONSTRUCTION". It did not: `createRequire` with a renamed
 * binding reopens `DEFAULT_SCHEMA`, the vector of GHSA-52cp-r559-cp3m (merge key splice)
 * and date coercion, without failing lint, test, typecheck or runtime.
 *
 * These cases exercise the LOGIC of the guard, not the repo: exercising it through the repo would require
 * COMMITTING the evasion, which is the opposite of what the guard exists to prevent.
 *
 * THE FIXTURES ARE BUILT FROM `MODULE`, never written literally: the first
 * version of this block used the literal and made THIS file be detected as an importer,
 * breaking the neighbouring test.
 */
describe('yaml import boundary: evasion matrix (#131)', () => {
  const detect = (src: string): boolean => IMPORT_RE.test(stripComments(src));
  const M = MODULE;

  const MUST_CATCH: readonly (readonly [string, string])[] = [
    ['createRequire with alias', `const y = require_('${M}');`],
    ['createRequire with alias (double quotes)', `const y = require2("${M}");`],
    ['import without space (side-effect)', `import"${M}";`],
    ['import without space (default)', `import x from"${M}";`],
    ['subpath', `import { load } from '${M}/dist/js-yaml.mjs';`],
    ['from-import', `import { load } from '${M}';`],
    ['side-effect', `import '${M}';`],
    ['dynamic', `const y = await import('${M}');`],
    ['literal require', `const y = require('${M}');`],
  ];

  for (const [name, src] of MUST_CATCH) {
    it(`test_guard_catches: ${name}`, () => {
      expect(detect(src)).toBe(true);
    });
  }

  it('test_double_slash_inside_string_does_not_hide_the_import', () => {
    expect(detect(`const u = 'https://x'; const y = await import('${M}');`)).toBe(true);
  });

  it('test_block_comment_inside_string_does_not_hide_the_import', () => {
    expect(detect(`const u = '/*'; import { load } from '${M}';`)).toBe(true);
  });
});
