import { describe, expect, it } from 'vitest';

import { normalizeOkfPath } from './okf-path.js';

describe('normalizeOkfPath (zip-slip / traversal defense)', () => {
  it('strips a leading slash (absolute -> relative)', () => {
    expect(normalizeOkfPath('/tables/customers.md')).toBe('tables/customers.md');
  });
  it('resolves .. by popping, never escaping the root', () => {
    expect(normalizeOkfPath('../../etc/passwd')).toBe('etc/passwd');
    expect(normalizeOkfPath('a/../../b')).toBe('b');
    expect(normalizeOkfPath('..')).toBe('');
  });
  it('collapses empty segments and .', () => {
    expect(normalizeOkfPath('///a//./b')).toBe('a/b');
  });
  it('strips a windows drive letter and normalizes backslashes', () => {
    expect(normalizeOkfPath('C:\\windows\\system32')).toBe('windows/system32');
  });
  it('strips control characters', () => {
    expect(normalizeOkfPath('a' + String.fromCharCode(1) + 'b/c')).toBe('ab/c');
  });
  it('leaves a normal relative path intact', () => {
    expect(normalizeOkfPath('tables/customers.md')).toBe('tables/customers.md');
  });
  it('returns empty for empty / non-string input', () => {
    expect(normalizeOkfPath('')).toBe('');
    expect(normalizeOkfPath(undefined as unknown as string)).toBe('');
  });
});
