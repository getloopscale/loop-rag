/**
 * M10 edge-scopes-foundation (T1.1) — RED tests for the `rag:` scope hierarchy.
 *
 * `scopeSatisfies(granted, required)` answers "does this key's scope set satisfy
 * the required scope?", honoring `rag:platform-admin ⊇ rag:admin`. The negative
 * least-privilege assertion (platform-admin does NOT satisfy a data verb) is the
 * load-bearing invariant for M11's per-verb enforcement.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/edge-scopes-foundation-blueprint.md
 */
import { describe, expect, test } from 'vitest';

import { RAG_DATA_SCOPES, resolveScopes, scopeSatisfies } from './scope-hierarchy.js';

describe('scopeSatisfies — rag: scope implication', () => {
  test('exact membership satisfies', () => {
    expect(scopeSatisfies(['rag:read'], 'rag:read')).toBe(true);
  });

  test('rag:platform-admin satisfies a rag:admin requirement (⊇)', () => {
    expect(scopeSatisfies(['rag:platform-admin'], 'rag:admin')).toBe(true);
  });

  test('rag:platform-admin also satisfies itself', () => {
    expect(scopeSatisfies(['rag:platform-admin'], 'rag:platform-admin')).toBe(true);
  });

  test('rag:platform-admin does NOT satisfy rag:read/write/delete (least privilege)', () => {
    expect(scopeSatisfies(['rag:platform-admin'], 'rag:read')).toBe(false);
    expect(scopeSatisfies(['rag:platform-admin'], 'rag:write')).toBe(false);
    expect(scopeSatisfies(['rag:platform-admin'], 'rag:delete')).toBe(false);
  });

  test('rag:admin does NOT satisfy a rag:platform-admin requirement', () => {
    expect(scopeSatisfies(['rag:admin'], 'rag:platform-admin')).toBe(false);
  });

  test('unrelated scope does not satisfy', () => {
    expect(scopeSatisfies(['rag:read', 'rag:write'], 'rag:admin')).toBe(false);
  });

  test('empty grants satisfy nothing', () => {
    expect(scopeSatisfies([], 'rag:read')).toBe(false);
  });
});

describe('RAG_DATA_SCOPES — data-verb default set', () => {
  test('contains exactly the three data verbs', () => {
    expect([...RAG_DATA_SCOPES]).toEqual(['rag:read', 'rag:write', 'rag:delete']);
  });

  test('excludes admin and platform-admin (two-axis model, ADR D3)', () => {
    expect(RAG_DATA_SCOPES).not.toContain('rag:admin');
    expect(RAG_DATA_SCOPES).not.toContain('rag:platform-admin');
  });
});

describe('resolveScopes — stored JSONB → Principal scope set (EC-1)', () => {
  test('NULL scopes backfill to RAG_DATA_SCOPES', () => {
    expect(resolveScopes(null)).toEqual(['rag:read', 'rag:write', 'rag:delete']);
  });

  test('undefined scopes backfill to RAG_DATA_SCOPES', () => {
    expect(resolveScopes(undefined)).toEqual(['rag:read', 'rag:write', 'rag:delete']);
  });

  test('a non-null stored array is NOT widened (no-widen — M12 limited key)', () => {
    expect(resolveScopes(['rag:read'])).toEqual(['rag:read']);
  });

  test('an explicit empty array stays empty (EDGE — no data access, not backfilled)', () => {
    expect(resolveScopes([])).toEqual([]);
  });

  test('a malformed object value backfills to RAG_DATA_SCOPES (NEGATIVE)', () => {
    const result = resolveScopes({});
    expect(Array.isArray(result)).toBe(true);
    expect(result).toEqual(['rag:read', 'rag:write', 'rag:delete']);
  });

  test('a malformed string value backfills to RAG_DATA_SCOPES (NEGATIVE)', () => {
    const result = resolveScopes('rag:read');
    expect(Array.isArray(result)).toBe(true);
    expect(result).toEqual(['rag:read', 'rag:write', 'rag:delete']);
  });
});
