/**
 * M11 ingest-robustness — in-memory DocumentsRepository behaviour.
 *
 * Pins the three M11 store contracts (ADR D1/D2):
 *  - version defaults to 1 on create (T1.1)
 *  - checkExternalId is workspace+collection scoped (T2.1, isolation)
 *  - updateWithVersionBump increments version + resets status (T2.1)
 *
 * The Postgres sibling (`documents-store-pg.ts`) implements the same contract
 * against real Postgres; these unit tests use the in-memory impl (DIP).
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryDocumentsRepository, type CreateDocumentInput } from './documents-store.js';

const WS = 'ws_a';
const COL = 'col_1';

function input(overrides: Partial<CreateDocumentInput> = {}): CreateDocumentInput {
  return {
    collection_id: COL,
    name: 'doc.txt',
    source_type: 'raw',
    source_uri: null,
    sha256_hash: 'hash-v1',
    ...overrides,
  };
}

describe('documents-store (in-memory) — M11 version + external_id', () => {
  it('create sets version to 1', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create(WS, input());
    expect(doc.version).toBe(1);
  });

  it('checkExternalId finds a doc only within the owning workspace+collection', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create(WS, input({ external_id: 'ext-1' }));

    // same workspace + collection → found
    expect(await repo.checkExternalId(WS, COL, 'ext-1')).toMatchObject({ id: created.id });
    // different workspace → not found (isolation)
    expect(await repo.checkExternalId('ws_other', COL, 'ext-1')).toBeUndefined();
    // different collection → not found
    expect(await repo.checkExternalId(WS, 'col_other', 'ext-1')).toBeUndefined();
    // empty external_id sentinel → never matches
    expect(await repo.checkExternalId(WS, COL, '')).toBeUndefined();
  });

  it('updateWithVersionBump increments version, replaces content, resets status to pending', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create(WS, input({ external_id: 'ext-1', sha256_hash: 'hash-v1' }));
    expect(created.version).toBe(1);

    const bumped = await repo.updateWithVersionBump(
      WS,
      created.id,
      input({ external_id: 'ext-1', name: 'doc-v2.txt', sha256_hash: 'hash-v2' }),
    );

    expect(bumped?.version).toBe(2);
    expect(bumped?.name).toBe('doc-v2.txt');
    expect(bumped?.sha256_hash).toBe('hash-v2');
    expect(bumped?.status).toBe('pending');
    expect(bumped?.external_id).toBe('ext-1');
  });

  it('updateWithVersionBump returns undefined for a doc outside the caller workspace', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create(WS, input({ external_id: 'ext-1' }));
    expect(await repo.updateWithVersionBump('ws_other', created.id, input())).toBeUndefined();
  });
});
