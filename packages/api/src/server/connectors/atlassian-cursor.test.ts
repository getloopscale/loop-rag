/**
 * M18 — parseSince (shared Atlassian watermark cursor) unit tests. Edge (valid cursors)
 * + negative (unparseable / non-object / non-RFC3339 → first-sync undefined).
 */
import { describe, expect, it } from 'vitest';

import { parseSince } from './atlassian-cursor.js';

describe('parseSince', () => {
  it('returns the watermark from a valid {since} cursor', () => {
    expect(parseSince(JSON.stringify({ since: '2026-03-03T00:00:00Z' }))).toBe('2026-03-03T00:00:00Z');
    expect(parseSince(JSON.stringify({ since: '2026-03-03 12:00' }))).toBe('2026-03-03 12:00');
    expect(parseSince(JSON.stringify({ since: '2026-03-03' }))).toBe('2026-03-03');
  });

  it('returns undefined (first sync) for an absent / empty cursor', () => {
    expect(parseSince(undefined)).toBeUndefined();
    expect(parseSince('')).toBeUndefined();
  });

  // NEGATIVE — an unparseable / non-object / array cursor → first sync (never throws).
  it('returns undefined for malformed cursors', () => {
    expect(parseSince('not json')).toBeUndefined();
    expect(parseSince('"a string"')).toBeUndefined();
    expect(parseSince('[1,2,3]')).toBeUndefined();
    expect(parseSince(JSON.stringify({ notSince: 'x' }))).toBeUndefined();
  });

  // NEGATIVE — a non-RFC3339 `since` is REJECTED (defense-in-depth: it is interpolated into
  // a CQL/JQL query string; a stray quote or SQL-ish payload must never reach the predicate).
  it('rejects a non-RFC3339 since value (query-injection defense)', () => {
    expect(parseSince(JSON.stringify({ since: '" OR 1=1 --' }))).toBeUndefined();
    expect(parseSince(JSON.stringify({ since: 'yesterday' }))).toBeUndefined();
    expect(parseSince(JSON.stringify({ since: '2026' }))).toBeUndefined();
  });
});
