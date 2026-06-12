import { describe, expect, it } from 'vitest';
import { ElementSchema } from '../../../src/contract/element/element.js';
import { makeId } from '../../../src/contract/_shared/id.js';

/**
 * Element integration tests focus on shape round-trip via Zod. The actual
 * "/elements" CRUD persistence is not part of the MVP DB schema (elements
 * are typically derived from parsing, not stored as first-class rows).
 * These tests validate that the contract accepts every upstream ApiElement
 * sub-shape we care about.
 */
describe('element shapes (T2.6)', () => {
  const base = {
    id: makeId('elt'),
    document_id: makeId('doc'),
    index: 0,
    location: { kind: 'char_index' as const, start: 0, end: 10 },
    created_at: new Date().toISOString(),
  };

  it('GET /documents/{id}/elements — list element shapes parse', () => {
    const elements = [
      { ...base, kind: 'text', text: 'hello' },
      { ...base, id: makeId('elt'), kind: 'title', text: 'H1', level: 1 },
      { ...base, id: makeId('elt'), kind: 'table', rows: [['a', 'b'], ['c', 'd']], has_header: false },
      { ...base, id: makeId('elt'), kind: 'figure', caption: null },
      { ...base, id: makeId('elt'), kind: 'code', text: 'console.log(1)', language: 'ts' },
      { ...base, id: makeId('elt'), kind: 'caption', text: 'fig 1' },
    ];
    for (const e of elements) expect(ElementSchema.safeParse(e).success).toBe(true);
  });

  it('GET /elements/{id} — single element shape parses with bbox location', () => {
    const e = {
      ...base,
      location: { kind: 'bbox' as const, page: 1, x0: 0, y0: 0, x1: 100, y1: 50 },
      kind: 'text',
      text: 'page content',
    };
    expect(ElementSchema.safeParse(e).success).toBe(true);
  });
});
