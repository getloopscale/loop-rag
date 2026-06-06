/**
 * Repository-contract tests for DocumentsRepository (T3.1). Mirrors the
 * R4.1.2 T1.1/T2.1 pattern: exercise the in-memory repo DIRECTLY against
 * the interface (no HTTP yet — handlers ship at T4.2). 6 contract tests
 * cover happy paths + 404 + checkContentHash idempotency match.
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';

describe('DocumentsRepository (in-memory contract)', () => {
  it('create assigns id with doc_ prefix + status=pending + timestamps', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create({
      collection_id: 'col_test',
      name: 'sample.pdf',
      source_type: 'raw',
      sha256_hash: 'abc123',
    });
    expect(doc.id).toMatch(/^doc_/);
    expect(doc.collection_id).toBe('col_test');
    expect(doc.status).toBe('pending');
    expect(doc.name).toBe('sample.pdf');
    expect(doc.source_type).toBe('raw');
    expect(doc.source_uri).toBeNull();
    expect(doc.sha256_hash).toBe('abc123');
    expect(doc.idempotency_key).toBeNull();
    expect(doc.created_at).toBeTruthy();
    expect(doc.updated_at).toBeTruthy();
  });

  it('get returns the created document by id; unknown id returns undefined', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create({
      collection_id: 'col_x',
      name: 'a.txt',
      source_type: 'raw',
      sha256_hash: 'hash1',
    });
    const fetched = await repo.get(created.id);
    expect(fetched).toEqual(created);
    const missing = await repo.get('doc_nonexistent');
    expect(missing).toBeUndefined();
  });

  it('list filters by collection_id when provided; returns all when omitted', async () => {
    const repo = createInMemoryDocumentsRepository();
    const docA = await repo.create({
      collection_id: 'col_a',
      name: '1',
      source_type: 'raw',
      sha256_hash: 'h1',
    });
    const docB = await repo.create({
      collection_id: 'col_b',
      name: '2',
      source_type: 'raw',
      sha256_hash: 'h2',
    });
    const all = await repo.list();
    expect(all).toHaveLength(2);
    const onlyA = await repo.list({ collection_id: 'col_a' });
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]?.id).toBe(docA.id);
    const onlyB = await repo.list({ collection_id: 'col_b' });
    expect(onlyB[0]?.id).toBe(docB.id);
  });

  it('update applies partial changes + refreshes updated_at; unknown id returns undefined', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create({
      collection_id: 'col_y',
      name: 'orig.pdf',
      source_type: 'raw',
      sha256_hash: 'hashy',
    });
    // wait a millisecond so updated_at differs deterministically
    await new Promise<void>((r) => setTimeout(r, 2));
    const updated = await repo.update(created.id, { status: 'processing' });
    expect(updated?.status).toBe('processing');
    expect(updated?.name).toBe('orig.pdf'); // unchanged
    expect(updated?.updated_at).not.toBe(created.updated_at);
    const missing = await repo.update('doc_nope', { status: 'failed' });
    expect(missing).toBeUndefined();
  });

  it('delete returns true on hit, false on miss; deletes are observable', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create({
      collection_id: 'col_z',
      name: 'gone.txt',
      source_type: 'raw',
      sha256_hash: 'hz',
    });
    expect(await repo.delete(doc.id)).toBe(true);
    expect(await repo.get(doc.id)).toBeUndefined();
    expect(await repo.delete(doc.id)).toBe(false);
  });

  it('checkContentHash returns existing doc on match within same collection (D5 idempotency); sentinel "" never matches', async () => {
    const repo = createInMemoryDocumentsRepository();
    const original = await repo.create({
      collection_id: 'col_idem',
      name: 'first.txt',
      source_type: 'raw',
      sha256_hash: 'deadbeef',
    });

    // Same collection, same hash → existing doc returned (T4.2 EC-2 race recovery uses this)
    const match = await repo.checkContentHash('col_idem', 'deadbeef');
    expect(match?.id).toBe(original.id);

    // Different collection, same hash → no match (scoped per collection per D4)
    const noMatch = await repo.checkContentHash('col_other', 'deadbeef');
    expect(noMatch).toBeUndefined();

    // Sentinel '' MUST NOT match — partial unique idx semantics (legacy R1.5 inserts)
    await repo.create({
      collection_id: 'col_idem',
      name: 'legacy.txt',
      source_type: 'raw',
      sha256_hash: '',
    });
    const sentinel = await repo.checkContentHash('col_idem', '');
    expect(sentinel).toBeUndefined();
  });
});
