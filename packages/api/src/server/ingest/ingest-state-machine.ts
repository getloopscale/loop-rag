/**
 * Pure state machine for the document ingest pipeline. Two layers:
 *   - STATUS (documents.status column): {pending, processing, ready, failed,
 *     deleting} — the high-level lifecycle state observable to callers.
 *   - STAGE (documents.current_step column): {pending, parsing, embedding,
 *     storing} — the internal pipeline step the worker is currently
 *     executing.
 *
 * STATUS-layer helpers (`canTransition`, `isTerminal`, `isCancellable`)
 * operate on the 5-state set. STAGE-layer helper (`nextStage`) operates on
 * the 4-step linear progression. The two layers are intentionally NOT a
 * union — STATUS reflects what the caller sees; STAGE reflects internal
 * worker progress. T4.1 worker reads BOTH (status for cancel checks,
 * stage for checkpoint progression).
 *
 * EC-3 absorbed: `deleting` is a NEW STATUS state added in v1.1 so the
 * handler can transition `documents.status = 'deleting'` BEFORE
 * `boss.cancel(jobId)` BEFORE cascade delete (avoids race where worker
 * writes checkpoints to soon-deleted rows). `isCancellable` returns true
 * for `pending` and `processing` only (the EC-3 cancel-before-cascade
 * path in T4.2 handler uses this to decide whether to issue boss.cancel).
 *
 * Lib-side `packages/rag/src/core/document/document-status.ts` still
 * enumerates 4 states (no `deleting`) — that is INTENTIONAL divergence:
 * the api-side `deleting` is a transient handler-coordination concept
 * that does NOT need to be observable to lib consumers. Reconciliation
 * (extend lib schema OR add ADR for permanent api-only `deleting`) is
 * tracked in implementation Followups.
 *
 * @see ADR D1 (state machine PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED)
 * @see ADR D3 (per-stage Postgres checkpoints + state machine)
 * @see EC-3 (deleting state for in-flight cancel coordination — absorbed v1.1)
 */

export type DocumentStatus =
  | 'pending'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'deleting';

export type IngestStage = 'pending' | 'parsing' | 'embedding' | 'storing';

/**
 * STATUS transition table. STRICT — only declared transitions return true
 * from `canTransition`; all other (from, to) pairs return false (incl.
 * self-loops, direct pending→ready, and any transition out of a terminal
 * state).
 *
 * F-arch-pass2-1 absorbed (re-review v1.5 HIGH): pending→failed direct
 * transition added. Concrete consumer materialized — the worker.ts catch
 * lane (F-inf-2 + F-dom-inf-2026-06-07-2 absorbed in v1.2/v1.4) MUST be
 * able to transition documents to 'failed' when the pending→processing
 * entry update itself throws (transient pg connection error). Before
 * this, canTransition('pending', 'failed') returned false and the catch
 * lane's update was silently rejected by PostgresDocumentsRepository,
 * leaving the doc stuck in 'pending'. Adding this direct transition is
 * semantically clean (a job failing before any successful state change
 * IS a job failure) and the integration test
 * `documents-pg.integration.test.ts` pins the new edge against real
 * Postgres.
 */
const TRANSITIONS: Readonly<Record<DocumentStatus, ReadonlySet<DocumentStatus>>> =
  Object.freeze({
    pending: Object.freeze(
      new Set<DocumentStatus>(['processing', 'failed', 'deleting']),
    ),
    // #74 re-ingest reset: processing→pending lets PUT /:id/raw|/url cancel the
    // in-flight job and re-queue new content (the handler cancels the confirmed-
    // current job, then a fresh job re-ingests). Only the re-ingest CAS ever
    // writes status='pending' on an existing row (the worker never does), so
    // this edge is scoped to re-ingest.
    processing: Object.freeze(
      new Set<DocumentStatus>(['ready', 'failed', 'deleting', 'pending']),
    ),
    // EC-1 (r4-api-documents-file-upload): ready→pending enables content
    // replacement via PUT /v1/documents/:id/raw and PUT .../url. The doc
    // is re-ingested with new content; old chunks are deleted before enqueue.
    ready: Object.freeze(new Set<DocumentStatus>(['pending'])),
    // F-arch-3 + ADR D6 retry semantics: failed → processing is the
    // explicit operator-triggered retry path (POST /v1/documents/:id/retry),
    // which re-runs the SAME content (checkpoint-aware). #74 adds failed →
    // pending: the re-ingest reset that replaces a failed doc's content with
    // NEW content (distinct from retry — full re-process, no checkpoint skip).
    failed: Object.freeze(new Set<DocumentStatus>(['processing', 'pending'])),
    deleting: Object.freeze(new Set<DocumentStatus>()),
  });

// EC-1: ready removed from TERMINAL — it now has ready→pending for content
// replacement. `failed` stays in TERMINAL for the worker's idempotent-skip
// semantics (isTerminal), but is NOT a dead-end: it has out-edges failed→
// processing (retry, same content) and, since #74, failed→pending (re-ingest
// reset, new content).
const TERMINAL: ReadonlySet<DocumentStatus> = Object.freeze(
  new Set<DocumentStatus>(['failed', 'deleting']),
);

const CANCELLABLE: ReadonlySet<DocumentStatus> = Object.freeze(
  new Set<DocumentStatus>(['pending', 'processing']),
);

const STAGE_NEXT: Readonly<Record<IngestStage, IngestStage | undefined>> =
  Object.freeze({
    pending: 'parsing' as const,
    parsing: 'embedding' as const,
    embedding: 'storing' as const,
    storing: undefined,
  });

export function canTransition(from: DocumentStatus, to: DocumentStatus): boolean {
  return TRANSITIONS[from].has(to);
}

/**
 * Throw a uniform, greppable error when a status change is not a legal
 * transition. No-op when `from === to` (a status-preserving write is never a
 * transition). `context` is the caller's identity (e.g.
 * `PostgresDocumentsRepository.update`) so the message pinpoints the source.
 *
 * #74: the shared enforcement point for the `update` / `updateIfUnchanged` write
 * paths of BOTH the Postgres and the in-memory stores — the in-memory double
 * being more permissive than PG is what let the re-ingest 500 (and the
 * stuck-in-pending) ship undetected. DRY: 2 PG call-sites + 2 in-memory
 * call-sites route through here. (The M11 `updateWithVersionBump` external_id
 * path resets to `pending` directly and is intentionally not routed through
 * here — all `*→pending` reset edges except `deleting` are legal, and that path
 * has its own idempotency semantics.)
 */
export function assertTransition(
  from: DocumentStatus,
  to: DocumentStatus,
  context: string,
): void {
  if (from !== to && !canTransition(from, to)) {
    throw new Error(`${context}: invalid transition ${from} -> ${to}`);
  }
}

export function isTerminal(state: DocumentStatus): boolean {
  return TERMINAL.has(state);
}

export function isCancellable(state: DocumentStatus): boolean {
  return CANCELLABLE.has(state);
}

export function nextStage(current: IngestStage): IngestStage | undefined {
  return STAGE_NEXT[current];
}
