import { describe, expect, it } from 'vitest';

import { parseTokenCap } from './graph-token-cap.js';

describe('parseTokenCap (ROADMAP-v6 M1)', () => {
  it('test_unset_or_empty_is_undefined_no_cap', () => {
    expect(parseTokenCap(undefined, 'X')).toBeUndefined();
    expect(parseTokenCap('', 'X')).toBeUndefined();
  });

  it('test_zero_is_a_real_cap_of_zero', () => {
    expect(parseTokenCap('0', 'X')).toBe(0);
  });

  it('test_valid_positive_is_parsed', () => {
    expect(parseTokenCap('5000', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toBe(5000);
  });

  it('test_bad_value_throws_fail_fast', () => {
    // A typo must throw at boot, never silently disable the ceiling.
    expect(() => parseTokenCap('abc', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/invalid/);
    expect(() => parseTokenCap('-1', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/integer/);
  });

  it('test_fractional_value_is_rejected', () => {
    // A token count is an integer; a fractional cap is nonsensical → fail-fast.
    expect(() => parseTokenCap('1.5', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/integer/);
  });
});
