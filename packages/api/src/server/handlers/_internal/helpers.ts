/**
 * Shared handler helpers — extracted per DRY (code review finding #78, #79).
 * Used by documents.ts + collections.ts + retrievals.ts + answers.ts.
 */

import { EmbedderError } from '@usetheo/rag/embedders';
import { LlmProviderError } from '@usetheo/rag/llm-providers';
import { PipelineError } from '@usetheo/rag/pipeline';
import { RerankerError } from '@usetheo/rag/rerankers';
import { RetrieverError } from '@usetheo/rag/retrievers';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';
import type { ZodType } from 'zod';

import { isCancellable, type DocumentStatus } from '../../ingest/ingest-state-machine.js';
import { JOB_NAMES } from '../../queue/queue.js';
import { isInfraRetrieverError } from '../../shared/handler-errors.js';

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
    await queue.cancel(JOB_NAMES.INGEST_DOCUMENT, jobId);
  } catch {
    // best-effort — the stale job fences itself out (worker #74); the fresh
    // job the caller enqueues owns the doc.
  }
}

/**
 * Map domain errors (EmbedderError, RetrieverError, LlmProviderError, PipelineError)
 * to HTTP responses. Returns undefined if the error is not a known domain error.
 * Extracted from duplicate catch blocks in retrievals.ts + answers.ts.
 */
export function mapDomainErrorToResponse(
  c: Context,
  err: unknown,
): Response | undefined {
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
