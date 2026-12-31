/**
 * Unit tests for the pure `_mapRow` helper (DB-row → Document type mapping) in
 * `documents-store-pg.ts` (T3.2). Transition validation moved to the shared
 * `assertTransition` in the state machine (#74), tested in
 * `ingest-state-machine.test.ts` — this file no longer duplicates it.
 *
 * Integration tests against live Postgres pgvector live at T5.1.
 *
 * @see T3.1 documents-store.ts (Document type + DocumentsRepository contract)
 * @see T2.4 ingest-state-machine.ts (canTransition + assertTransition source)
 */
import type { DocumentRow } from 'looprag-core/vectorstore';
import { describe, expect, it } from 'vitest';

import { _mapRow } from './documents-store-pg.js';

function makeRow(overrides: Partial<DocumentRow> = {}): DocumentRow {
  const base: DocumentRow = {
    id: 'doc_test123',
    workspace_id: 'default',
    collection_id: 'col_test',
    status: 'pending',
    current_step: null,
    name: 'sample.pdf',
    external_id: null,
    source_type: 'raw',
    source_uri: null,
    size_bytes: null,
    page_count: null,
    chunk_count: null,
    metadata: {},
    errors: [],
    failure: null,
    version: 1,
    sha256_hash: 'abc123',
    text_sha256: null,
    idempotency_key: null,
    owner_id: null,
    verified_by: null,
    verified_at: null,
    verified_until: null,
    source_connection_id: null,
    deleted_at: null,
    ingest_job_id: null,
    ingest_lease_until: null,
    created_at: new Date('2026-06-06T00:00:00Z'),
    updated_at: new Date('2026-06-06T00:00:00Z'),
  };
  return { ...base, ...overrides };
}

describe('_mapRow (DB row → Document)', () => {
  it('maps a minimal row preserving all 13 Document fields', () => {
    const doc = _mapRow(makeRow());
    expect(doc.id).toBe('doc_test123');
    expect(doc.collection_id).toBe('col_test');
    expect(doc.status).toBe('pending');
    expect(doc.name).toBe('sample.pdf');
    expect(doc.source_type).toBe('raw');
    expect(doc.source_uri).toBeNull();
    expect(doc.sha256_hash).toBe('abc123');
    expect(doc.idempotency_key).toBeNull();
    // M11: version + external_id must be mapped (regression guard).
    expect(doc.external_id).toBeNull();
    expect(doc.version).toBe(1);
    expect(doc.metadata).toEqual({});
    expect(doc.created_at).toBe('2026-06-06T00:00:00.000Z');
    expect(doc.updated_at).toBe('2026-06-06T00:00:00.000Z');
  });

  it('M11: maps external_id and a bumped version', () => {
    const doc = _mapRow(makeRow({ external_id: 'ext-42', version: 3 }));
    expect(doc.external_id).toBe('ext-42');
    expect(doc.version).toBe(3);
  });

  it('preserves source_uri when source_type=url', () => {
    const doc = _mapRow(
      makeRow({ source_type: 'url', source_uri: 'https://example.com/doc.pdf' }),
    );
    expect(doc.source_type).toBe('url');
    expect(doc.source_uri).toBe('https://example.com/doc.pdf');
  });

  it('preserves idempotency_key when present', () => {
    const doc = _mapRow(makeRow({ idempotency_key: 'caller-supplied-key' }));
    expect(doc.idempotency_key).toBe('caller-supplied-key');
  });

  it('preserves richer metadata jsonb shapes', () => {
    const doc = _mapRow(
      makeRow({ metadata: { tags: ['a', 'b'], priority: 5, deep: { nested: true } } }),
    );
    expect(doc.metadata).toEqual({
      tags: ['a', 'b'],
      priority: 5,
      deep: { nested: true },
    });
  });

  it('shows the text and the job id kept outside metadata', () => {
    const doc = _mapRow(makeRow({ metadata: { team: 'ops' }, ingest_job_id: 'job-2' }), {
      content: 'stored apart',
      loaded_chunks: '[]',
    });
    expect(doc.metadata).toEqual({ team: 'ops', raw_content: 'stored apart', loaded_chunks: '[]', job_id: 'job-2' });
  });

  it('does not bring back a job the previous release cleared', () => {
    const doc = _mapRow(makeRow({ metadata: { raw_content: 'new text' }, ingest_job_id: 'replaced-job' }));
    expect(doc.metadata).toEqual({ raw_content: 'new text' });
  });

  it('casts each DocumentStatus value through correctly', () => {
    for (const status of ['pending', 'processing', 'ready', 'failed', 'deleting'] as const) {
      const doc = _mapRow(makeRow({ status }));
      expect(doc.status).toBe(status);
    }
  });

  it('emits ISO strings for created_at + updated_at regardless of Date input', () => {
    const doc = _mapRow(
      makeRow({
        created_at: new Date('2026-01-01T12:34:56.789Z'),
        updated_at: new Date('2026-01-02T00:00:00.000Z'),
      }),
    );
    expect(doc.created_at).toBe('2026-01-01T12:34:56.789Z');
    expect(doc.updated_at).toBe('2026-01-02T00:00:00.000Z');
  });

  it('preserves sentinel sha256_hash="" from R1.5 legacy rows (Path 2 absorbed)', () => {
    const doc = _mapRow(makeRow({ sha256_hash: '' }));
    expect(doc.sha256_hash).toBe('');
  });
});
// #74: the `_validateStateTransition` unit block was removed with the helper it
// pinned — transition validation is now enforced by `assertTransition` in the
// state machine (tested in `ingest-state-machine.test.ts`) and consumed by both
// the PG and in-memory stores. The transition table (incl. the new #74 reset
// edges) is the single tested authority; this file no longer duplicates it.
