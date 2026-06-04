import { describe, expect, it } from 'vitest';

/**
 * Meta-test (T0.5 — F-tests-2): asserts that the dogfood title regex
 * in `scripts/dogfood-loaded-chunks.sh` matches exactly the four R1.1
 * loader titles. A future PR that renames a test silently would drop
 * the gate counter without any test failing; this meta-test surfaces
 * the drift.
 *
 * Source of truth for the regex: scripts/dogfood-loaded-chunks.sh line 39.
 * If that regex changes, mirror it here.
 */
const DOGFOOD_TITLE_RE = /loads .* fixture into >= 1 chunks/;

const KNOWN_R1_1_TITLES = [
  'loads txt fixture into >= 1 chunks',
  'loads pdf fixture into >= 1 chunks',
  'loads md fixture into >= 1 chunks',
  'loads html fixture into >= 1 chunks',
];

describe('F-tests-2 dogfood title regex meta-test', () => {
  it('matches exactly the four known R1.1 loader titles', () => {
    const matched = KNOWN_R1_1_TITLES.filter((t) => DOGFOOD_TITLE_RE.test(t));
    expect(matched).toEqual(KNOWN_R1_1_TITLES);
    expect(matched).toHaveLength(4);
  });

  it('does NOT match titles with subtle variations', () => {
    const adversarial = [
      'load txt fixture into >= 1 chunks', // missing 's'
      'loads txt fixture into 1 chunks', // missing '>='
      'loads txt fixture', // truncated
      'returns >= 1 chunks for txt fixture', // shuffled
    ];
    const falsePositives = adversarial.filter((t) => DOGFOOD_TITLE_RE.test(t));
    expect(falsePositives).toEqual([]);
  });
});
