import { describe, expect, it } from 'vitest';
import { IdSchema, makeId, PrefixError } from '../id.js';

describe('makeId', () => {
  it('produces {prefix}_{24 lowercase alphanumeric chars}', () => {
    const id = makeId('col');
    expect(id).toMatch(/^col_[a-z0-9]{24}$/);
  });

  it('two consecutive calls produce different ids', () => {
    expect(makeId('doc')).not.toBe(makeId('doc'));
  });

  it('1000 calls produce zero collisions', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(makeId('chk'));
    expect(seen.size).toBe(1000);
  });

  it('rejects uppercase prefix at runtime (EC-10)', () => {
    expect(() => makeId('COL' as 'col')).toThrow(PrefixError);
  });

  it('rejects prefix with hyphens or dots (EC-10)', () => {
    expect(() => makeId('co-l' as 'col')).toThrow(PrefixError);
    expect(() => makeId('co.l' as 'col')).toThrow(PrefixError);
  });

  it('rejects prefix shorter than 2 chars (D2 length bound)', () => {
    expect(() => makeId('c' as 'co')).toThrow(PrefixError);
  });

  it('rejects prefix longer than 4 chars (D2 length bound)', () => {
    expect(() => makeId('toolong' as 'tool')).toThrow(PrefixError);
  });
});

describe('IdSchema', () => {
  it('accepts a valid id matching the prefix', () => {
    const id = makeId('col');
    expect(IdSchema('col').safeParse(id).success).toBe(true);
  });

  it('rejects an id whose prefix differs', () => {
    const id = makeId('doc');
    expect(IdSchema('col').safeParse(id).success).toBe(false);
  });

  it('rejects an id missing the underscore separator', () => {
    expect(IdSchema('col').safeParse('colaaaaaaaaaaaaaaaaaaaaaaa').success).toBe(false);
  });

  it('rejects an id with uppercase chars in the cuid portion', () => {
    expect(IdSchema('col').safeParse('col_ABCDEFGHIJKLMNOPQRSTUVWX').success).toBe(false);
  });

  it('factory rejects invalid prefix at construction (v1.2 SEPA MINOR)', () => {
    expect(() => IdSchema('COL' as 'col')).toThrow(PrefixError);
    expect(() => IdSchema('co-l' as 'col')).toThrow(PrefixError);
    expect(() => IdSchema('c' as 'co')).toThrow(PrefixError);
  });
});
