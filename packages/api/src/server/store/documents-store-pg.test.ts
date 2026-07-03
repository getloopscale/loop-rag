/**
 * Unit tests for pure helpers in `documents-store-pg.ts` (T3.2). 12 tests
 * exercise `_mapRow` (DB-row → Document type mapping) and
 * `_validateStateTransition` (wraps canTransition from T2.4 state machine).
 *
 * Integration tests against live Postgres pgvector live at T5.1.
 *
 * @see T3.1 documents-store.ts (Document type + DocumentsRepository contract)
 * @see T2.4 ingest-state-machine.ts (canTransition source)
 */
import type { DocumentRow } from '@usetheo/rag/vectorstore';
import { describe, expect, it } from 'vitest';

import { _mapRow, _validateStateTransition } from './documents-store-pg.js';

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
    version: 1,
    sha256_hash: 'abc123',
    idempotency_key: null,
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

describe('_validateStateTransition (wraps canTransition from T2.4)', () => {
  it('allows pending → processing', () => {
    expect(_validateStateTransition('pending', 'processing')).toBe(true);
  });

  it('allows processing → ready and processing → failed', () => {
    expect(_validateStateTransition('processing', 'ready')).toBe(true);
    expect(_validateStateTransition('processing', 'failed')).toBe(true);
  });

  it('allows pending → deleting and processing → deleting (EC-3)', () => {
    expect(_validateStateTransition('pending', 'deleting')).toBe(true);
    expect(_validateStateTransition('processing', 'deleting')).toBe(true);
  });

  it('rejects invalid transitions from ready/deleting/failed; EC-1 ready→pending + ADR D6 failed→processing allowed', () => {
    // deleting is STRICT terminal
    for (const to of ['pending', 'processing', 'ready', 'failed', 'deleting'] as const) {
      expect(_validateStateTransition('deleting', to)).toBe(false);
    }
    // EC-1: ready → pending allowed (content replacement)
    expect(_validateStateTransition('ready', 'pending')).toBe(true);
    // All other ready transitions forbidden
    for (const to of ['processing', 'ready', 'failed', 'deleting'] as const) {
      expect(_validateStateTransition('ready', to)).toBe(false);
    }
    // F-arch-3: failed → processing allowed (retry)
    expect(_validateStateTransition('failed', 'processing')).toBe(true);
    for (const to of ['pending', 'ready', 'failed', 'deleting'] as const) {
      expect(_validateStateTransition('failed', to)).toBe(false);
    }
  });

  // F-arch-pass2-1 absorbed (re-review pass-2 v1.5 HIGH): pending→failed
  // is now permitted (concrete consumer is the worker.ts catch lane for
  // entry-write throws). pending→ready remains forbidden (no concrete
  // consumer; would skip work).
  it('rejects direct pending → ready (STRICT — must go through processing)', () => {
    expect(_validateStateTransition('pending', 'ready')).toBe(false);
  });

  it('F-arch-pass2-1 — accepts direct pending → failed (catch-lane entry-throw path)', () => {
    expect(_validateStateTransition('pending', 'failed')).toBe(true);
  });
});
