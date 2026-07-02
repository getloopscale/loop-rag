/**
 * Integration tests — ElementsRepository (Postgres) for r4-api-elements T3.2.
 *
 * Exercises the real elements table: insertMany → list (cursor) → getById,
 * EC-4 idempotency (ON CONFLICT (document_id,index) DO NOTHING), and cascade
 * delete when the parent document is removed. Skips when LOOPKNOWLEDGE_PG_URI absent.
 */
import type { Element } from 'looprag/contract/element';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresElementsRepository } from '../../src/server/store/elements-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

async function seedDocument(collectionId: string, documentId: string): Promise<void> {
  const pool = await getPool();
  await pool.query("INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING", [collectionId, `c-${collectionId}`]);
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1, $2, 'pending', 'doc', 'raw')",
    [documentId, collectionId],
  );
}

function el(index: number, over: Partial<Element> = {}): Element {
  return {
    id: `elt_${'a'.repeat(20)}${String(index).padStart(4, '0')}`,
    document_id: 'doc_el',
    index,
    location: { kind: 'char_index', start: index, end: index + 3 },
    created_at: '2026-06-21T00:00:00.000Z',
    kind: 'text',
    text: `p${index}`,
    ...over,
  } as Element;
}

describeIntegration('ElementsRepository → Postgres (T3.2 integration)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_elements_pg_insertMany_then_list_round_trips', async () => {
    await seedDocument('col_el', 'doc_el');
    const repo = createPostgresElementsRepository(await getPool());
    const n = await repo.insertMany('default', 'col_el', [
      el(0, { kind: 'title', text: 'T', level: 1 }),
      el(1, { kind: 'text', text: 'body' }),
      el(2, { kind: 'table', text: undefined, rows: [['a', 'b']], has_header: true } as Partial<Element>),
    ]);
    expect(n).toBe(3);
    const { items } = await repo.listByDocumentId('default', 'doc_el');
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: 'title', text: 'T', level: 1 });
    expect(items[2]).toMatchObject({ kind: 'table', rows: [['a', 'b']], has_header: true });
    expect(await repo.getById('default', items[1]!.id)).toMatchObject({ kind: 'text', text: 'body' });
  });

  it('test_elements_pg_insertMany_empty_is_noop', async () => {
    const repo = createPostgresElementsRepository(await getPool());
    expect(await repo.insertMany('default', 'col_el', [])).toBe(0); // EC-2
  });

  it('test_elements_pg_insertMany_idempotent_on_conflict', async () => {
    await seedDocument('col_el2', 'doc_el2');
    const repo = createPostgresElementsRepository(await getPool());
    const a = el(0, { document_id: 'doc_el2' });
    await repo.insertMany('default', 'col_el2', [a]);
    // EC-4: same (document_id,index), different id → conflict → inserted 0
    const dup = el(0, { document_id: 'doc_el2', id: `elt_${'b'.repeat(24)}` });
    expect(await repo.insertMany('default', 'col_el2', [dup])).toBe(0);
    expect((await repo.listByDocumentId('default', 'doc_el2')).items).toHaveLength(1);
  });

  it('test_elements_pg_cascade_on_document_delete', async () => {
    await seedDocument('col_el3', 'doc_el3');
    const repo = createPostgresElementsRepository(await getPool());
    await repo.insertMany('default', 'col_el3', [el(0, { document_id: 'doc_el3' }), el(1, { document_id: 'doc_el3' })]);
    const pool = await getPool();
    await pool.query('DELETE FROM documents WHERE id = $1', ['doc_el3']);
    expect((await repo.listByDocumentId('default', 'doc_el3')).items).toHaveLength(0);
  });
});
