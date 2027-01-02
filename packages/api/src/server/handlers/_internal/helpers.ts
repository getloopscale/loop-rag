/**
 * Shared handler helpers — extracted per DRY (code review finding #78, #79).
 * Used by documents.ts + collections.ts + retrievals.ts + answers.ts.
 */

import type { Context } from 'hono';
import { EmbedderError } from 'looprag-core/embedders';
import { LlmProviderError } from 'looprag-core/llm-providers';
import { PipelineError } from 'looprag-core/pipeline';
import { RerankerError } from 'looprag-core/rerankers';
import { BreakerOpenError } from 'looprag-core/resilience';
import { RetrieverError } from 'looprag-core/retrievers';
import type PgBoss from 'pg-boss';
import type { ZodType } from 'zod';

import { isCancellable, type DocumentStatus } from '../../ingest/ingest-state-machine.js';
import { enqueueIngestJob } from '../../ingest/resolve-ingest.js';
import { getPrincipal } from '../../middleware/auth.js';
import { mapPgError } from '../../persistence/pg-error-http.js';
import { laneFor, queueNameOf, WAITING_FILE } from '../../queue/ingest-jobs.js';
import { isInfraRetrieverError } from '../../shared/handler-errors.js';
import type { DocumentsRepository } from '../../store/documents-store.js';

/**
 * Parse and return the JSON body from a Hono Context.
 *
 * When a Zod `schema` is provided, the body is validated and unknown
 * fields are rejected (returns 422 on failure). Without a schema the
 * body is returned as-is for backward compatibility with existing callers.
 */
export async function readJsonBody<T extends object>(
  c: Context,
  schema?: ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    // missing body / non-JSON content-type
    raw = {};
  }
  if (raw === null || typeof raw !== 'object') {
    raw = {};
  }

  if (schema === undefined) {
    return raw as T;
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    // Throw a ZodValidationError that the handler can catch (or let Hono
    // serialize as 500 — but callers should `.catch` and return 422).
    const err = new Error('Validation failed') as Error & { zodErrors: unknown };
    err.zodErrors = result.error.flatten();
    throw err;
  }
  return result.data;
}

// ---------- offset/limit pagination (F#6 DRY) ----------

/**
 * Parse `?limit=&offset=` query params into a clamped {limit, offset}.
 * Extracted per DRY (code review F#6) — the identical clamp was inlined in
 * GET /v1/documents and GET /v1/collections. limit ∈ [1, 1000] (default 100),
 * offset ≥ 0 (default 0). Non-numeric input falls back to the defaults.
 */
export function parseOffsetPagination(
  limitRaw: string | undefined,
  offsetRaw: string | undefined,
): { limit: number; offset: number } {
  const limit = Math.min(Math.max(parseInt(limitRaw ?? '100', 10) || 100, 1), 1000);
  const offset = Math.max(parseInt(offsetRaw ?? '0', 10) || 0, 0);
  return { limit, offset };
}

// ---------- shared constants (T1.8 DRY) ----------

/** Max raw content size — shared across documents.ts + documents-content.ts. */
export const MAX_RAW_CONTENT_BYTES = Number(
  process.env['DOCUMENTS_MAX_RAW_CONTENT_BYTES'] ?? 10_485_760,
);

/** Longest email address the API accepts (RFC 5321 path limit). Checked before any
 * email regex runs, so caller input never reaches a pattern unbounded (#321). */
export const MAX_EMAIL_LENGTH = 254;

// ---------- DRY helpers (T1.3 CC reduction) ----------

/**
 * Best-effort cancel of an active ingest job when the document is in a
 * cancellable state. Extracted from duplicate sites in documents.ts +
 * documents-content.ts.
 *
 * #74 (CONC-02): a cancel FAILURE no longer strands the doc. The re-ingest
 * callers reset the row to `pending` and enqueue a FRESH job regardless; the
 * stale (un-cancelled, still-running) job fences ITSELF out via its `job_id`
 * (worker #74 CONC-01). So this is void + swallows the cancel error — there is
 * no state in which blocking the re-ingest on a cancel failure is correct.
 */
export async function tryCancelActiveJob(
  status: DocumentStatus,
  metadata: Readonly<Record<string, unknown>>,
  queue: Pick<PgBoss, 'cancel'> | undefined,
): Promise<void> {
  if (!isCancellable(status) || queue === undefined) return;
  const jobId = typeof metadata['job_id'] === 'string' ? metadata['job_id'] : undefined;
  if (jobId === undefined) return;
  try {
    await queue.cancel(queueNameOf(laneFor(metadata, 'import')), jobId);
  } catch {
    // best-effort — the stale job fences itself out (worker #74); the fresh
    // job the caller enqueues owns the doc.
  }
}

/**
 * Fallback `Retry-After` for a shed call whose error carries no cooldown.
 *
 * Matches the shipped `LOOPRAG_BREAKER_HALF_OPEN_MS` default, so the fallback and the
 * configured value agree out of the box (review F-api-5).
 */
const DEFAULT_SHED_RETRY_AFTER_SECONDS = 30;

/**
 * Map domain errors (EmbedderError, RetrieverError, LlmProviderError, PipelineError)
 * to HTTP responses. Returns undefined if the error is not a known domain error.
 * Extracted from duplicate catch blocks in retrievals.ts + answers.ts.
 */
export function mapDomainErrorToResponse(
  c: Context,
  err: unknown,
): Response | undefined {
  // v9-M3 T2.2 — a SHED call, ordered FIRST because it is the only branch here that did
  // not contact anything: the provider was never asked. 429 rather than 503 is
  // deliberate and required by the plan's Acceptance Criteria (status < 500): a 5xx says
  // "we broke", and a caller's client library will often retry it immediately, which is
  // precisely the traffic load-shedding exists to stop. 429 + Retry-After says "back
  // off, come back later" — the reaction the breaker actually wants
  // (`error-handling.md § 2` — errors are explicit and typed; § 3 — fail clear).
  if (err instanceof BreakerOpenError) {
    return c.json(
      {
        error: 'provider_circuit_open',
        detail: err.message,
        provider: err.provider,
        state: err.state,
      },
      {
        status: 429,
        // review F-api-5: derived from the cooldown the circuit was configured with, not
        // a constant. `DEFAULT_SHED_RETRY_AFTER_SECONDS` covers a `BreakerOpenError`
        // raised by something other than the cockatiel adapter (a test double, a future
        // adapter), so the header is never absent or `undefined`.
        headers: {
          'Retry-After': String(err.retryAfterSeconds ?? DEFAULT_SHED_RETRY_AFTER_SECONDS),
        },
      },
    );
  }
  if (err instanceof EmbedderError) {
    return c.json(
      { error: 'embedder_unavailable', detail: (err as Error).message },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
  if (err instanceof RetrieverError) {
    if (isInfraRetrieverError(err)) {
      return c.json(
        { error: 'retrieval_infra_error', detail: err.message },
        { status: 503, headers: { 'Retry-After': '5' } },
      );
    }
    const refused = mapPgError(err);
    if (refused?.body.error === 'invalid_text') return c.json(refused.body, refused.status);
    return c.json({ error: 'retrieval_failed', detail: err.message }, 422);
  }
  if (err instanceof LlmProviderError) {
    return c.json(
      { error: 'llm_unavailable', detail: (err as Error).message },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
  if (err instanceof PipelineError) {
    return c.json({ error: 'answer_failed', detail: (err as Error).message }, 422);
  }
  // r4-api-reranking (ADR D4): a reranker model-load/inference failure is infra,
  // retryable — surface as a typed 503 (Unbreakable Rule 8).
  if (err instanceof RerankerError) {
    return c.json(
      { error: 'rerank_infra_error', detail: (err as Error).message },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
  return undefined;
}

// ---------- Re-ingest optimistic-concurrency helpers (issue #71/#74/#76) ----------
// Shared by every re-ingest path (PUT /raw, /url, /file) so all three enforce
// the same CAS + reset semantics (DRY — Rule 12).

/** The ETag of a document whose content is at `version`. */
export function versionEtag(version: number): string {
  return `"${version}"`;
}

/**
 * The version an `If-Match` header asks for. `undefined` when there is no header or it is `*`.
 * A proxy that compresses responses may turn the ETag into a weak one, so `W/"3"` is accepted.
 */
export function parseIfMatch(header: string | undefined): number | 'invalid' | undefined {
  if (header === undefined || header.trim() === '*') return undefined;
  const match = /^(?:W\/)?"(\d{1,9})"$/.exec(header.trim());
  return match === null ? 'invalid' : Number(match[1]);
}

/** The edit started from a version that is no longer the current one. */
export function versionMismatch(c: Context, id: string, currentVersion: number): Response {
  c.header('ETag', versionEtag(currentVersion));
  return c.json(
    {
      error: 'version_mismatch',
      id,
      current_version: currentVersion,
      detail: 'the page changed after it was read; read it again and merge the edit',
    },
    412,
  );
}

/** The edit does not say which version it started from, so it could replace the text of somebody else. */
export function versionRequired(c: Context, id: string, currentVersion: number): Response {
  c.header('ETag', versionEtag(currentVersion));
  return c.json(
    {
      error: 'if_match_required',
      id,
      current_version: currentVersion,
      detail: 'send If-Match with the ETag of the page that was read, or * to replace whatever is there',
    },
    428,
  );
}

/**
 * Issue #71: the re-ingest optimistic-concurrency loser. Returned when the store
 * CAS reports `conflict` — a concurrent re-ingest already mutated the document's
 * (status, job_id) since this request observed it.
 */
export function documentConflict(c: Context, id: string): Response {
  return c.json(
    { error: 'document_conflict', id, detail: 'the document was modified by a concurrent re-ingest; retry' },
    409,
  );
}

/**
 * Issue #74 (EC-1): re-ingest was attempted on a document being deleted.
 * `deleting→pending` is forbidden; validated at the boundary (fail-fast) → typed 409.
 */
export function documentDeleting(c: Context, id: string): Response {
  return c.json(
    { error: 'document_deleting', id, detail: 'the document is being deleted and cannot be re-ingested' },
    409,
  );
}

/** The `job_id` a re-ingest CAS conditions on, or null when none is recorded (issue #71). */
export function observedJobId(metadata: Readonly<Record<string, unknown>>): string | null {
  return typeof metadata['job_id'] === 'string' ? metadata['job_id'] : null;
}

/**
 * Build the metadata a re-ingest reset writes: existing metadata + new fields,
 * with `job_id` CLEARED (issue #74 CONC-01) so a reset row `{pending, null}` is
 * distinguishable from an entry-write throw `{pending, <this job>}` — a stale
 * worker cannot mistake the re-ingested doc for its own. The fresh `job_id` is
 * stamped by `enqueueFreshIngestJob`.
 */
export function reingestMetadata(
  existing: Readonly<Record<string, unknown>>,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing, ...extra };
  delete next['job_id'];
  // #104 — `ocr_gap` is a server-authoritative ingest signal; a re-ingest re-derives it
  // (the /file path re-detects + re-sets after this; raw/url correctly leave it absent).
  delete next['ocr_gap'];
  delete next['page_starts'];
  delete next[WAITING_FILE];
  return next;
}

/**
 * Issue #74: enqueue exactly one fresh ingest job for a document a winning
 * re-ingest just reset to `pending`. Re-reads the post-CAS row so
 * `enqueueIngestJob` stamps the fresh `job_id` onto current state. Shared by all
 * three re-ingest paths (#76). `queue` is guaranteed present by the caller's
 * queue guard; the check is defensive.
 */
export async function enqueueFreshIngestJob(
  c: Context,
  repository: DocumentsRepository,
  queue: PgBoss | undefined,
  id: string,
): Promise<void> {
  if (queue === undefined) return;
  const pending = await repository.get(getPrincipal(c).workspaceId, id);
  if (pending !== undefined) {
    await enqueueIngestJob(getPrincipal(c).workspaceId, queue, repository, pending, 'edit');
  }
}
