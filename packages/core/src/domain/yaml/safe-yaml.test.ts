import { describe, expect, it } from 'vitest';

import { parseYamlSafely } from './safe-yaml.js';

describe('parseYamlSafely', () => {
  it('parses a mapping to a plain object', () => {
    expect(parseYamlSafely('a: 1\nb: two')).toEqual({ a: 1, b: 'two' });
  });

  it('keeps a merge key literal (the unsafe merge type is not in the schema)', () => {
    // The security contract. Under DEFAULT_SCHEMA `<<` splices the anchored map into the
    // parent; here it must survive as an ordinary key so no merge-key chain is expanded.
    const parsed = parseYamlSafely('base: &a\n  k: 1\n<<: *a') as Record<string, unknown>;
    expect(parsed['<<']).toEqual({ k: 1 });
    expect(parsed['k']).toBeUndefined();
  });

  it('keeps a date-like scalar as a string', () => {
    const parsed = parseYamlSafely('t: 2024-01-01') as Record<string, unknown>;
    expect(typeof parsed['t']).toBe('string');
    expect(parsed['t']).toBe('2024-01-01');
  });

  it('throws on malformed input rather than swallowing it', () => {
    // The facade is a mechanism, not a policy: the CALLER owns the failure decision
    // (`.claude/rules/error-handling.md § 2`). okf-frontmatter.ts is the one that
    // fails closed; swallowing here would silently change behavior for every future caller.
    expect(() => parseYamlSafely('a: [unclosed')).toThrow();
  });

  it('returns undefined for an empty document', () => {
    expect(parseYamlSafely('')).toBeUndefined();
  });
});
