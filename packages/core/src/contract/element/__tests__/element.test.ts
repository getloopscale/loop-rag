import { describe, expect, it } from 'vitest';
import { makeId } from '../../_shared/id.js';
import { ElementSchema } from '../element.js';
import { CharacterIndexLocationSchema } from '../location.js';

describe('CharacterIndexLocationSchema', () => {
  it('requires end >= start', () => {
    expect(
      CharacterIndexLocationSchema.safeParse({ kind: 'char_index', start: 10, end: 5 }).success,
    ).toBe(false);
    expect(
      CharacterIndexLocationSchema.safeParse({ kind: 'char_index', start: 0, end: 5 }).success,
    ).toBe(true);
  });
});

describe('ElementSchema (discriminated)', () => {
  const baseLoc = { kind: 'char_index' as const, start: 0, end: 10 };
  const base = {
    id: makeId('elt'),
    document_id: makeId('doc'),
    index: 0,
    location: baseLoc,
    created_at: new Date().toISOString(),
  };
  it('id must match elt_ prefix', () => {
    const bad = { ...base, id: makeId('doc'), kind: 'text', text: 'hi' };
    expect(ElementSchema.safeParse(bad).success).toBe(false);
  });
  it('parses text element', () => {
    expect(ElementSchema.safeParse({ ...base, kind: 'text', text: 'hello' }).success).toBe(true);
  });
  it('parses title element with level', () => {
    expect(
      ElementSchema.safeParse({ ...base, kind: 'title', text: 'H', level: 2 }).success,
    ).toBe(true);
  });
  it('parses table element with rows', () => {
    expect(
      ElementSchema.safeParse({
        ...base,
        kind: 'table',
        rows: [['a', 'b']],
        has_header: true,
      }).success,
    ).toBe(true);
  });
  it('rejects unknown kind', () => {
    expect(ElementSchema.safeParse({ ...base, kind: 'unknown' }).success).toBe(false);
  });
});
