import type { Element } from '@usetheo/rag/contract/element';
import { describe, expect, it } from 'vitest';

import { createInMemoryElementsRepository } from './elements-store.js';

function el(index: number, over: Partial<Element> = {}): Element {
  return {
    id: `elt_${'a'.repeat(20)}${String(index).padStart(4, '0')}`,
    document_id: 'doc_1',
    index,
    location: { kind: 'char_index', start: index, end: index + 1 },
    created_at: '2026-06-21T00:00:00.000Z',
    kind: 'text',
    text: `para ${index}`,
    ...over,
  } as Element;
}

describe('ElementsRepository in-memory (T3.2)', () => {
  it('test_elements_insertMany_empty_is_noop', async () => {
    const repo = createInMemoryElementsRepository();
    expect(await repo.insertMany('default', 'col_1', [])).toBe(0); // EC-2
  });

  it('test_elements_insertMany_then_list_round_trips_each_kind', async () => {
    const repo = createInMemoryElementsRepository();
    const elements: Element[] = [
      el(0, { kind: 'title', text: 'T', level: 2 }),
      el(1, { kind: 'text', text: 'body' }),
      el(2, { kind: 'code', text: 'x=1', language: 'py' }),
      el(3, { kind: 'figure', text: undefined, caption: 'cap' } as Partial<Element>),
      el(4, { kind: 'table', text: undefined, rows: [['a', 'b']], has_header: true } as Partial<Element>),
    ];
    expect(await repo.insertMany('default', 'col_1', elements)).toBe(5);
    const { items } = await repo.listByDocumentId('default', 'doc_1');
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ kind: 'title', text: 'T', level: 2 });
    expect(items[2]).toMatchObject({ kind: 'code', language: 'py' });
    expect(items[3]).toMatchObject({ kind: 'figure', caption: 'cap' });
    expect(items[4]).toMatchObject({ kind: 'table', rows: [['a', 'b']], has_header: true });
  });

  it('test_elements_list_cursor_pagination_no_dup', async () => {
    const repo = createInMemoryElementsRepository();
    await repo.insertMany('default', 'col_1', [el(0), el(1), el(2), el(3)]);
    const p1 = await repo.listByDocumentId('default', 'doc_1', { limit: 2 });
    const p2 = await repo.listByDocumentId('default', 'doc_1', { limit: 2, cursor: p1.next_cursor });
    const ids1 = p1.items.map((e) => e.index);
    const ids2 = p2.items.map((e) => e.index);
    expect(ids1).toEqual([0, 1]);
    expect(ids2).toEqual([2, 3]);
    expect(ids1.filter((i) => ids2.includes(i))).toEqual([]);
  });

  it('test_elements_get_by_id_and_404', async () => {
    const repo = createInMemoryElementsRepository();
    const [only] = [el(0)];
    await repo.insertMany('default', 'col_1', [only]);
    expect(await repo.getById('default', only.id)).toMatchObject({ index: 0 });
    expect(await repo.getById('default', 'elt_missing')).toBeNull();
  });

  it('test_elements_delete_by_document_id', async () => {
    const repo = createInMemoryElementsRepository();
    await repo.insertMany('default', 'col_1', [el(0), el(1)]);
    expect(await repo.deleteByDocumentId('default', 'doc_1')).toBe(2);
    expect((await repo.listByDocumentId('default', 'doc_1')).items).toHaveLength(0);
  });

  it('test_elements_insertMany_idempotent_on_index', async () => {
    const repo = createInMemoryElementsRepository();
    await repo.insertMany('default', 'col_1', [el(0), el(1)]);
    // EC-4: re-insert same (document_id,index) → no duplicates
    await repo.insertMany('default', 'col_1', [el(0, { id: 'elt_' + 'b'.repeat(24) }), el(1, { id: 'elt_' + 'c'.repeat(24) })]);
    expect((await repo.listByDocumentId('default', 'doc_1')).items).toHaveLength(2);
  });
});
