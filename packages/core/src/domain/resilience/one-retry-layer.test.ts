/**
 * v9-M3 T3.1 — the regression guard for "exactly one retry layer" (ADR D5).
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.1
 *
 * `executeWithBackoff` had exactly four production callers, all on the metered AI path,
 * and all four were migrated to the vendor SDKs' own retry after a per-SDK audit. The
 * helper and its test were therefore deleted in the same commit — a partially removed
 * helper would be an exported symbol with no production caller, which
 * `code-quality-golden-rule.md § 3` classifies as `dead_code_unallowlisted_typescript`,
 * a FAIL_HARD.
 *
 * This test is what stops it coming back by accident. A future contributor who
 * re-introduces an in-call retry loop restores the 3 × 3 = 9-upstream-calls-per-request
 * amplification this milestone removed, and nothing else in the suite would notice: the
 * per-provider attempt tests only see the layer inside their own adapter.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function walkTypescriptSources(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkTypescriptSources(full, acc);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

describe('one retry layer per logical call (v9-M3 ADR D5)', () => {
  it('test_execute_with_backoff_has_no_production_callers', () => {
    const offenders = walkTypescriptSources(SRC_ROOT)
      .filter((file) => /from\s+['"][^'"]*execute-with-backoff/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC_ROOT, file));

    expect(offenders).toEqual([]);
  });

  it('the helper module itself is gone, not merely unreferenced', () => {
    // An unreferenced-but-present helper is exactly the state `/code-quality` flags as
    // FAIL_HARD, and it is also the state a half-finished migration leaves behind.
    const survivors = walkTypescriptSources(SRC_ROOT)
      .map((file) => relative(SRC_ROOT, file))
      .filter((file) => file.includes('execute-with-backoff'));

    expect(survivors).toEqual([]);
  });
});
