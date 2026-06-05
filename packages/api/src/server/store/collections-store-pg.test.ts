/**
 * Unit tests for the pure helpers inside collections-store-pg
 * (`_synthesizeName` + `_mapRow`). Absorbs review HIGH H2/H4:
 * plan T1.2 RED checkpoints for pure-function behavior were skipped
 * during /implement under "drizzle mocks are too brittle"; that
 * rationale does NOT apply to pure helpers that have no I/O.
 *
 * Pure-function coverage here PLUS DB-roundtrip coverage in the
 * integration suite (collections-pg.integration.test.ts) jointly
 * give airtight EC-2 invariant verification: this file pins the
 * helpers' exact-match reversal contract; the integration suite
 * proves the helpers wire correctly into actual Drizzle queries.
 */
import { describe, expect, it } from 'vitest';

import { collections } from '@usetheo/rag/vectorstore';

import { _mapRow, _synthesizeName } from './collections-store-pg.js';

type Row = typeof collections.$inferSelect;

const baseRow = (overrides: Partial<Row>): Row =>
  ({
    id: 'col_abcdef0123456789',
    name: 'placeholder',
    description: null,
    is_default: false,
    context_aware: false,
    metadata_schema: null,
    pages_hosted_limit_monthly: null,
    pages_processed_limit_monthly: null,
    pages_hosted_limit_max: null,
    pages_processed_limit_max: null,
    limit_exceeded_at: null,
    created_at: new Date('2026-06-05T12:00:00Z'),
    updated_at: new Date('2026-06-05T12:00:00Z'),
    ...overrides,
  }) as Row;

describe('_synthesizeName', () => {
  it('uses last-8-chars suffix of id for typical cuid2-prefixed ids', () => {
    expect(_synthesizeName('col_abcdef0123456789')).toBe('unnamed-23456789');
  });

  it('uses the full string when id is shorter than 8 chars', () => {
    expect(_synthesizeName('col_xyz')).toBe('unnamed-col_xyz');
  });

  it('is deterministic — same input yields same output', () => {
    const id = 'col_qwertyuiop1234';
    expect(_synthesizeName(id)).toBe(_synthesizeName(id));
  });
});

describe('_mapRow EC-2 invariant — exact-match reversal of synthetic name', () => {
  it('REVERSES synthetic name back to null when EXACT match to id-suffix synthesis', () => {
    const id = 'col_abcdef0123456789';
    const row = baseRow({ id, name: `unnamed-${id.slice(-8)}` });
    expect(_mapRow(row).name).toBeNull();
  });

  it('PRESERVES legitimate name starting with `unnamed-` (the EC-2 critical case)', () => {
    // Operator may legitimately POST { name: 'unnamed-foo' } — must round-trip intact.
    expect(_mapRow(baseRow({ name: 'unnamed-foo' })).name).toBe('unnamed-foo');
    expect(_mapRow(baseRow({ name: 'unnamed-bar-baz' })).name).toBe('unnamed-bar-baz');
    expect(_mapRow(baseRow({ name: 'unnamed-2026-roadmap' })).name).toBe('unnamed-2026-roadmap');
  });

  it('PRESERVES a legitimate name that matches a DIFFERENT id-suffix shape (no false positive)', () => {
    // Row id ends in '00000000' but name has unrelated suffix-shaped value.
    const row = baseRow({ id: 'col_aaaaaaaa00000000', name: 'unnamed-12345678' });
    expect(_mapRow(row).name).toBe('unnamed-12345678');
  });

  it('PRESERVES a plain (non-synthetic) name as-is', () => {
    expect(_mapRow(baseRow({ name: 'docs-internal' })).name).toBe('docs-internal');
  });
});

describe('_mapRow metadata coercion (slice-mínimo invariant)', () => {
  it('coerces NULL metadata_schema to empty object', () => {
    expect(_mapRow(baseRow({ metadata_schema: null })).metadata).toEqual({});
  });

  it('passes through non-null metadata_schema as-is', () => {
    const meta = { tier: 'gold', owner: 'paulo' };
    expect(
      _mapRow(baseRow({ metadata_schema: meta as unknown as Row['metadata_schema'] })).metadata,
    ).toEqual(meta);
  });
});

describe('_mapRow created_at serialization', () => {
  it('produces an ISO-8601 string', () => {
    const row = baseRow({ created_at: new Date('2026-06-05T15:30:00Z') });
    const { created_at } = _mapRow(row);
    expect(created_at).toBe('2026-06-05T15:30:00.000Z');
  });
});
