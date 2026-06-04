/**
 * R1.4.x T4.1 (EC-2) — structural anchor for the dogfood gate.
 *
 * Original design (v1 of this file) attempted to compute the aggregate
 * via vitest using a `zzz-` filename prefix to force alphabetical-last
 * execution. That trick only orders WITHIN a directory; across
 * `tests/integration/retrievers/` + `tests/integration/embedders/` vitest
 * may run the aggregator BEFORE some embedder source tests have recorded
 * their pass, producing a stale `retrievers_hardening_gates_passed`.
 * Surface: real-pgvector dogfood run after Phase 4 ship showed metric=7
 * (race) instead of 8.
 *
 * Fix (R1.4.x v1.1 post-T4.1): the bash script `scripts/dogfood-
 * retrievers-hardening.sh` does the intersection in `jq` AFTER both
 * vitest invocations completed — race-free.
 *
 * This file keeps the STRUCTURAL anchor only — asserts the LOCKED_TITLES
 * constant has exactly 8 entries. If a developer edits scenario-titles.ts
 * adding or removing a title without updating the locked hard-cap, this
 * test surfaces it loudly in BOTH contract AND integration suites.
 */

import { describe, expect, it } from 'vitest';

import { LOCKED_TITLES } from '../../_helpers/scenario-titles.js';

describe('R1.4.x dogfood gate aggregator (structural anchor)', () => {
  it('locked_titles_constant_has_exactly_8_entries', () => {
    expect(LOCKED_TITLES).toHaveLength(8);
  });
});
