/**
 * Unit tests for pure helpers in `checkpoints-store-pg.ts` (T3.3). Mirrors
 * the T3.2 helper-test pattern: pin `_mapRow` shape + ordering invariants.
 * Integration tests against live Postgres pgvector live at T5.1.
 *
 * @see T1.2 schema (document_checkpoints with unique (doc_id, stage_name))
 * @see ADR D6 partial-failure recovery (checkpoints enable POST /retry skip-completed)
 */
import type { DocumentCheckpointRow } from 'looprag-core/vectorstore';
import { describe, expect, it } from 'vitest';

import {
  _extractCompletedStages,
  _mapRow,
  _sortByCompletedAtAsc,
} from './checkpoints-store-pg.js';

function makeRow(overrides: Partial<DocumentCheckpointRow> = {}): DocumentCheckpointRow {
  const base: DocumentCheckpointRow = {
    doc_id: 'doc_abc',
    workspace_id: 'default',
    stage_name: 'parsing',
    output_ref: null,
    completed_at: new Date('2026-06-06T00:00:00Z'),
  };
  return { ...base, ...overrides };
}

describe('_mapRow (DB row → Checkpoint)', () => {
  it('maps a minimal row preserving 4 fields', () => {
    const cp = _mapRow(makeRow());
    expect(cp.doc_id).toBe('doc_abc');
    expect(cp.stage_name).toBe('parsing');
    expect(cp.output_ref).toBeNull();
    expect(cp.completed_at).toBe('2026-06-06T00:00:00.000Z');
  });

  it('preserves output_ref string when present (e.g., S3 URI for parsed payload)', () => {
    const cp = _mapRow(
      makeRow({
        stage_name: 'embedding',
        output_ref: 's3://parsed/doc_abc/embedding.json',
      }),
    );
    expect(cp.output_ref).toBe('s3://parsed/doc_abc/embedding.json');
  });

  it('emits ISO string for completed_at regardless of Date input precision', () => {
    const cp = _mapRow(makeRow({ completed_at: new Date('2026-01-01T12:34:56.789Z') }));
    expect(cp.completed_at).toBe('2026-01-01T12:34:56.789Z');
  });
});

describe('_sortByCompletedAtAsc (ordering invariant for readCheckpoints)', () => {
  it('returns earliest-first ordering when input is reversed', () => {
    const rows = [
      makeRow({ stage_name: 'storing', completed_at: new Date('2026-06-06T03:00:00Z') }),
      makeRow({ stage_name: 'embedding', completed_at: new Date('2026-06-06T02:00:00Z') }),
      makeRow({ stage_name: 'parsing', completed_at: new Date('2026-06-06T01:00:00Z') }),
    ];
    const sorted = _sortByCompletedAtAsc(rows);
    expect(sorted.map((r) => r.stage_name)).toEqual(['parsing', 'embedding', 'storing']);
  });

  it('preserves input order when timestamps are already ascending', () => {
    const rows = [
      makeRow({ stage_name: 'parsing', completed_at: new Date('2026-06-06T01:00:00Z') }),
      makeRow({ stage_name: 'embedding', completed_at: new Date('2026-06-06T02:00:00Z') }),
    ];
    const sorted = _sortByCompletedAtAsc(rows);
    expect(sorted).toEqual(rows);
  });

  it('does NOT mutate the input array (immutability invariant)', () => {
    const rows = [
      makeRow({ stage_name: 'storing', completed_at: new Date('2026-06-06T03:00:00Z') }),
      makeRow({ stage_name: 'parsing', completed_at: new Date('2026-06-06T01:00:00Z') }),
    ];
    const originalOrder = rows.map((r) => r.stage_name);
    _sortByCompletedAtAsc(rows);
    expect(rows.map((r) => r.stage_name)).toEqual(originalOrder);
  });
});

describe('_extractCompletedStages (helper for listCompletedStages)', () => {
  it('returns just the stage_name values', () => {
    const checkpoints = [
      _mapRow(makeRow({ stage_name: 'parsing' })),
      _mapRow(makeRow({ stage_name: 'embedding' })),
    ];
    expect(_extractCompletedStages(checkpoints)).toEqual(['parsing', 'embedding']);
  });

  it('returns empty array for no checkpoints', () => {
    expect(_extractCompletedStages([])).toEqual([]);
  });
});
