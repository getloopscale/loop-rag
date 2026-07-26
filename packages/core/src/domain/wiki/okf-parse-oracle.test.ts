/**
 * Behavioral baseline oracle for `parseOkfFrontmatter` (issue #128, ADR D2).
 *
 * A committed snapshot of the parser's observable output over a fixed 12-construct
 * corpus, captured under `js-yaml@4.2.0` BEFORE the 4.3.0 bump. Re-running this test
 * against a changed dependency turns "the patch bump is drop-in" from an assumption
 * into a measurement — any diff names the failing construct id and halts the bump.
 *
 * It asserts through the PUBLIC `parseOkfFrontmatter` API only and never imports
 * `js-yaml`: asserting library internals is the anti-pattern in
 * `.claude/rules/testing.md § 6`, and from T4.1 onward the import is banned here.
 *
 * NEVER regenerate this snapshot to absorb a diff — that erases exactly the evidence
 * the oracle exists to produce (Unbreakable Rule 3).
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseOkfFrontmatter } from './okf-frontmatter.js';

interface BaselineEntry {
  readonly id: string;
  readonly yaml: string;
  readonly expected: { readonly okf: Record<string, unknown>; readonly content: string };
}

// Loaded at runtime rather than via a static JSON import: `packages/core` is ESM with
// `module: nodenext` + `verbatimModuleSyntax`, which would require a `with { type: 'json' }`
// attribute that no other file in this package uses. `node:fs` answers rungs 2/4 of the
// parsimony ladder without a new dependency.
const baseline = JSON.parse(
  readFileSync(new URL('./fixtures/okf-parse-baseline.json', import.meta.url), 'utf8'),
) as BaselineEntry[];

describe('okf parse oracle (js-yaml baseline)', () => {
  it('characterizes exactly the 12-construct corpus, including both schema-sensitive rows', () => {
    // Anti-vacuity: a truncated or empty snapshot must never satisfy this guard.
    expect(baseline).toHaveLength(12);
    const ids = baseline.map((e) => e.id);
    expect(ids).toContain('merge-key');
    expect(ids).toContain('date-like-timestamp');
    expect(new Set(ids).size).toBe(12);
  });

  it('matches the committed js-yaml baseline for every construct', () => {
    for (const entry of baseline) {
      const actual = parseOkfFrontmatter(entry.yaml);
      // The id rides in the assertion message so a diff names the failing construct.
      expect({ id: entry.id, ...actual }).toEqual({ id: entry.id, ...entry.expected });
    }
  });
});
