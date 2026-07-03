/**
 * M12 connector-foundation (T4.1) — resolveIngest service tests.
 * The 3-axis precedence at the service level (in-memory repo), proving the
 * extraction from the HTTP handler preserved the M11 contract.
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryDocumentsRepository, type CreateDocumentInput } from '../store/documents-store.js';

import { resolveIngest } from './resolve-ingest.js';

const WS = 'ws_a';
const COL = 'col_1';

function input(over: Partial<CreateDocumentInput> = {}): CreateDocumentInput {
  return { collection_id: COL, name: 'd.txt', source_type: 'raw', source_uri: null, sha256_hash: 'h1', ...over };
}

describe('resolveIngest (M12 T4.1)', () => {
  it('creates a fresh document (kind=created, version 1)', async () => {
    const repository = createInMemoryDocumentsRepository();
    const out = await resolveIngest({ repository }, WS, input({ external_id: 'x' }));
    expect(out.kind).toBe('created');
    if (out.kind === 'created') expect(out.document.version).toBe(1);
  });

  it('identical content is a cached no-op (kind=cached)', async () => {
    const repository = createInMemoryDocumentsRepository();
    await resolveIngest({ repository }, WS, input({ external_id: 'x', sha256_hash: 'same' }));
    const out = await resolveIngest({ repository }, WS, input({ external_id: 'x', sha256_hash: 'same' }));
    expect(out.kind).toBe('cached');
  });

  it('same external_id + changed content bumps the version (kind=version_bumped)', async () => {
    const repository = createInMemoryDocumentsRepository();
    await resolveIngest({ repository }, WS, input({ external_id: 'x', sha256_hash: 'v1' }));
    const out = await resolveIngest({ repository }, WS, input({ external_id: 'x', sha256_hash: 'v2', name: 'd2.txt' }));
    expect(out.kind).toBe('version_bumped');
    if (out.kind === 'version_bumped') expect(out.document.version).toBe(2);
  });

  it('a re-ingest of a deleting document fails-closed (kind=deleting_conflict)', async () => {
    const repository = createInMemoryDocumentsRepository();
    const created = await repository.create(WS, input({ external_id: 'x' }));
    await repository.update(WS, created.id, { status: 'deleting' });
    const out = await resolveIngest({ repository }, WS, input({ external_id: 'x', sha256_hash: 'v2' }));
    expect(out.kind).toBe('deleting_conflict');
  });
});
