import { describe, expect, it } from 'vitest';

import { sha256 } from './sha256-hash.js';

/**
 * Test vectors per NIST FIPS 180-4 (published reference values).
 * @see https://csrc.nist.gov/publications/detail/fips/180/4/final
 */
const NIST_SHA256_OF_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const NIST_SHA256_OF_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

describe('sha256', () => {
  it('sha256 of known input ("abc") returns NIST FIPS 180-4 expected hex', () => {
    expect(sha256('abc')).toBe(NIST_SHA256_OF_ABC);
  });

  it('sha256 of empty input returns NIST FIPS 180-4 empty hex', () => {
    expect(sha256('')).toBe(NIST_SHA256_OF_EMPTY);
  });

  it('sha256 handles Buffer and string equivalently when content matches (UTF-8)', () => {
    expect(sha256('abc')).toBe(sha256(Buffer.from('abc', 'utf8')));
  });
});
