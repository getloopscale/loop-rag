/**
 * R1.4.x T4.1 (EC-2) — dogfood gate aggregator.
 *
 * Filename `zzz-` prefix forces alphabetical-last execution within the
 * vitest integration glob — vitest sorts test files alphabetically by
 * default, so this file runs AFTER every sibling `*.test.ts` in the
 * retrievers/ + embedders/ directories has had a chance to record its
 * scenario pass.
 *
 * Contract (per plan v1.1 § Phase 4 T4.1 Deep Dive):
 *   1. Read `passed_titles[]` from `.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json`
 *   2. Intersect with `LOCKED_TITLES` (constant in tests/_helpers/scenario-titles.ts)
 *   3. Write `retrievers_hardening_gates_passed = count` to the same file
 *   4. Assert count === 8 (Goodhart-safe: this assertion does NOT itself
 *      count toward the metric)
 *
 * The contract test files MUST already have written their passes by the
 * time this file's `it` block runs. This requires running the npm test
 * suite (param-builder unit test) BEFORE this integration suite, OR
 * relying on a prior aggregator file that already accumulated the contract
 * count — the bash script `scripts/dogfood-retrievers-hardening.sh`
 * orchestrates the ordering. When this file runs OUTSIDE the bash
 * orchestration, it ONLY observes whatever passes have been recorded so
 * far.
 */

import { describe, expect, it } from 'vitest';

import {
  computeAggregate,
  readCurrentEvidence,
} from '../../_helpers/dogfood-evidence.js';
import { LOCKED_TITLES } from '../../_helpers/scenario-titles.js';
import { describeIntegration } from '../_helpers/env.js';

describeIntegration('R1.4.x dogfood gate aggregator (T4.1 EC-2)', () => {
  it('aggregator_computes_retrievers_hardening_gates_passed', () => {
    const passedCount = computeAggregate(LOCKED_TITLES);
    const current = readCurrentEvidence();

    // Surface which titles are missing — failure messages should make
    // the gap obvious without forcing the developer to inspect the JSON.
    const recorded = new Set(current.passed_titles);
    const missing = LOCKED_TITLES.filter((t) => !recorded.has(t));

    expect(
      passedCount,
      `retrievers_hardening_gates_passed = ${passedCount}; missing titles: ${JSON.stringify(missing)}`,
    ).toBe(8);
    expect(current.retrievers_hardening_gates_passed).toBe(8);
  });
});

// Plain describe (non-conditional) so the suite never SKIPs by accident —
// the assertion above only runs when describeIntegration's gate is open
// (LOOPKNOWLEDGE_PG_URI set), but we also need a stable structural anchor.
describe('R1.4.x dogfood gate aggregator (structural anchor)', () => {
  it('locked_titles_constant_has_exactly_8_entries', () => {
    expect(LOCKED_TITLES).toHaveLength(8);
  });
});
