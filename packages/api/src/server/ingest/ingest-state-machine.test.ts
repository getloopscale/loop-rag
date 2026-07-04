/**
 * Unit tests for ingest state machine (T2.4). Two layers:
 *   - STATUS: {pending, processing, ready, failed, deleting} (documents.status)
 *   - STAGE: {pending, parsing, embedding, storing} (documents.current_step)
 *
 * Helpers operate on DIFFERENT layers:
 *   canTransition / isTerminal / isCancellable → STATUS
 *   nextStage → STAGE
 *
 * @see ADR D1 (state machine PENDING -> PARSING -> EMBEDDING -> STORING -> SUCCESS/FAILED)
 * @see ADR D3 (per-stage Postgres checkpoints)
 * @see EC-3 (deleting state for in-flight cancel coordination)
 */
import { describe, expect, it } from 'vitest';

import {
  canTransition,
  isCancellable,
  isTerminal,
  nextStage,
} from './ingest-state-machine.js';

describe('canTransition (STATUS layer)', () => {
  it('pending can transition to processing', () => {
    expect(canTransition('pending', 'processing')).toBe(true);
  });

  it('processing can transition to ready or failed', () => {
    expect(canTransition('processing', 'ready')).toBe(true);
    expect(canTransition('processing', 'failed')).toBe(true);
  });

  it('cannot transition from a terminal state (except failed → processing for retry, ready → pending for content replacement)', () => {
    // deleting is STRICT terminal (no transitions allowed)
    for (const to of ['pending', 'processing', 'ready', 'failed', 'deleting'] as const) {
      expect(canTransition('deleting', to)).toBe(false);
    }
    // EC-1 (r4-api-documents-file-upload): ready → pending for content replacement
    expect(canTransition('ready', 'pending')).toBe(true);
    // All other ready → X transitions still forbidden
    for (const to of ['processing', 'ready', 'failed', 'deleting'] as const) {
      expect(canTransition('ready', to)).toBe(false);
    }
    // F-arch-3 fix: failed → processing IS the operator-triggered retry path
    expect(canTransition('failed', 'processing')).toBe(true);
    // #74: failed → pending IS the re-ingest reset (replace a failed doc's content)
    expect(canTransition('failed', 'pending')).toBe(true);
    // All other failed → X transitions still forbidden
    for (const to of ['ready', 'failed', 'deleting'] as const) {
      expect(canTransition('failed', to)).toBe(false);
    }
  });

  // #74: re-ingest is a RESET — a non-ready, non-deleting document can be
  // reset to `pending` (cancel any in-flight job, replace content, re-queue).
  // These edges join the existing ready→pending (EC-1); deleting→pending stays
  // forbidden (a doc being deleted must not be resurrected by a re-ingest).
  it('#74 — processing and failed can transition to pending (re-ingest reset)', () => {
    expect(canTransition('processing', 'pending')).toBe(true);
    expect(canTransition('failed', 'pending')).toBe(true);
    // deleting stays a strict dead-end — no re-ingest resurrection
    expect(canTransition('deleting', 'pending')).toBe(false);
  });

  it('pending or processing can transition to deleting (EC-3)', () => {
    expect(canTransition('pending', 'deleting')).toBe(true);
    expect(canTransition('processing', 'deleting')).toBe(true);
  });

  // F-arch-pass2-1 absorbed (re-review v1.5 HIGH): pending→failed direct
  // transition added. Concrete consumer is the worker.ts catch lane —
  // when the pending→processing entry update throws (transient pg error)
  // the catch must be able to transition the doc to 'failed'. Before
  // v1.5 this returned false and the catch's update was silently
  // rejected by PostgresDocumentsRepository, leaving the doc stuck in
  // 'pending'.
  it('F-arch-pass2-1 — pending can transition directly to failed (catch-lane entry-throw path)', () => {
    expect(canTransition('pending', 'failed')).toBe(true);
  });
});

describe('nextStage (STAGE layer)', () => {
  it('progresses through internal steps pending -> parsing -> embedding -> storing -> undefined', () => {
    expect(nextStage('pending')).toBe('parsing');
    expect(nextStage('parsing')).toBe('embedding');
    expect(nextStage('embedding')).toBe('storing');
    expect(nextStage('storing')).toBeUndefined();
  });
});

describe('isTerminal (STATUS layer)', () => {
  // EC-1: ready is no longer terminal (ready→pending for content replacement)
  it('ready is NOT terminal (EC-1: ready→pending for content replacement)', () => {
    expect(isTerminal('ready')).toBe(false);
  });

  it('failed is terminal', () => {
    expect(isTerminal('failed')).toBe(true);
  });
});

describe('isTerminal + isCancellable (EC-3)', () => {
  it('deleting is terminal AND isCancellable returns true for pending+processing', () => {
    expect(isTerminal('deleting')).toBe(true);
    expect(isCancellable('pending')).toBe(true);
    expect(isCancellable('processing')).toBe(true);
    expect(isCancellable('ready')).toBe(false);
    expect(isCancellable('failed')).toBe(false);
    expect(isCancellable('deleting')).toBe(false);
  });
});
