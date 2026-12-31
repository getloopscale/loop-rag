/**
 * Shared ingest orchestration + boundary validators for the `/v1/documents`
 * write surfaces (issue #83 — extracted from `documents.ts` to keep every
 * handler file within the 500-LoC budget). Behavior-preserving: these symbols
 * moved verbatim from `documents.ts`; both `documents.ts` (raw/url) and
 * `documents-write.ts` (multipart + PUT re-ingest) depend on them, so this
 * module is the single, cycle-free home (it imports nothing from the route
 * modules).
 */
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';

import type { formatFromMime } from '../ingest/element-ingest.js';
import { type ElementIngestDeps, ingestElements } from '../ingest/element-ingest.js';
import {
  resolveIngest,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import type { WaitingFiles } from '../ingest/waiting-files.js';
import type { Originals } from '../originals/originals.js';
import { isRestrictedDocumentKey } from '../store/document-readers.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type { CreateDocumentInput, DocumentsRepository } from '../store/documents-store.js';
import type { TrashRepository } from '../store/trash.js';
import type { WikiPagesReader } from '../store/wiki-pages.js';
import type { DnsResolver } from '../webhooks/url-safety.js';

/**
 * Supported ingest tiers (ROADMAP-v2 M4, ADR D2). `fast` (default) = text-only
 * light extraction; `hi_res` = M3 tables/images. `agentic_ocr` remains
 * schema-aware but rejected (YAGNI — only fast/hi_res ship).
 */
export type IngestMode = 'fast' | 'hi_res' | 'agentic_ocr';
const ALLOWED_MODES: ReadonlySet<IngestMode> = new Set(['fast', 'hi_res']);

/**
 * ROADMAP-v2 M4 — resolve a caller-supplied `mode`/`ingest_mode` value to an allowed
 * IngestMode. Returns the default `fast` for `undefined`/empty; `null` for any
 * present-but-unsupported value (a non-string object form, `agentic_ocr`, or a typo) so
 * the handler can 422. EC-2: an object (MediaModeParam) form is rejected here, not crashed.
 */
export function resolveIngestMode(raw: unknown): IngestMode | null {
  if (raw === undefined || raw === '') return 'fast';
  if (typeof raw === 'string' && ALLOWED_MODES.has(raw as IngestMode)) return raw as IngestMode;
  return null;
}

/**
 * F-dom-4 fix: per-fetch body size cap for URL ingest (POST/PUT `/url`). 25 MB
 * default; operators override via `DOCUMENTS_MAX_FETCH_BYTES`. Shared so the
 * POST (documents.ts) and PUT re-ingest (documents-write.ts) url paths agree.
 */
export const MAX_FETCH_BYTES = Number(process.env['DOCUMENTS_MAX_FETCH_BYTES'] ?? 26_214_400);

export interface DocumentsRoutesDeps {
  readonly repository: DocumentsRepository;
  /** Optional pg-boss queue. When absent, POST endpoints return 503. */
  readonly queue?: PgBoss;
  /** Test seam — production uses native fetch. */
  readonly fetcher?: (url: string) => Promise<string>;
  /** Test seam — passed through to assertPublicUrl. */
  readonly dnsResolver?: DnsResolver;
  /** r4-api-elements (D4): when present, elements are extracted + persisted on create. */
  readonly elementIngest?: ElementIngestDeps;
  /** M9 caching layer — when present, deleting a document bumps its collection
   * cache epoch (the corpus shrank → prior cached answers may be stale).
   * Fail-soft: a bump failure never blocks the delete. */
  readonly collectionsRepo?: CollectionsRepository;
  /** Keeps the uploaded files (#423). Without it only their text is kept. */
  readonly originals?: Originals | undefined;
  /** Holds the files that need OCR until the worker reads them. Absent, they are read in the request. */
  readonly waitingFiles?: WaitingFiles | undefined;
  /** Where a deleted wiki page goes (#345). Without it every deletion is final. */
  readonly trash?: Pick<TrashRepository, 'deletePage'> | undefined;
  /** The pages with their stored links. Without it the links are read from every text. */
  readonly wikiPages?: WikiPagesReader | undefined;
  /** M11 ingest-robustness (ADR D3): emit a signed document.version_created
   * webhook after an external_id re-ingest bumps the version. Wired at the
   * composition root to the signed delivery enqueuer; absent in queue-less mode. */
  readonly emitDocumentVersionCreated?: DocumentVersionCreatedEmitter;
}

export function notFound(c: Context, id: string): Response {
  return c.json({ error: 'document_not_found', id }, 404);
}

/**
 * F#15 (code review 2026-06-13): boundary validation for `name`. Returns a
 * 422 Response when invalid, undefined when acceptable. The DocumentSchema
 * invariant is `name: z.string().min(1)` — a missing/blank name must be
 * rejected before persistence, not silently stored.
 */
export function validateDocumentName(c: Context, name: unknown): Response | undefined {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return c.json({ error: 'invalid_name', detail: 'name must be a non-empty string' }, 422);
  }
  return undefined;
}

/** F#15: idempotency_key, when present, must be a string (or null/undefined). */
export function validateIdempotencyKey(c: Context, key: unknown): Response | undefined {
  if (key !== undefined && key !== null && typeof key !== 'string') {
    return c.json(
      { error: 'invalid_idempotency_key', detail: 'idempotency_key must be a string or null' },
      422,
    );
  }
  return undefined;
}

export function queueUnavailable(c: Context): Response {
  return c.json(
    {
      error: 'queue_unavailable',
      detail: 'LOOPRAG_PG_URI not set — async ingest queue is not configured',
    },
    503,
  );
}

/**
 * #104 — URL ingest is deliberately text-only (r4-api-elements D4/D6: the handler
 * fetches content via `res.text()`). A binary document (a PDF, first) fetched over
 * URL decodes to garbage text and would silently ingest as a title-only false-success —
 * the exact defect #103 closed on the multipart path, still open on the url paths.
 *
 * `detectPdfOcrGap` cannot run here: it needs the raw bytes for `pdfPageCount`, and the
 * url path never holds them (only the `res.text()` string). So instead of silently
 * ingesting garbage, we FAIL-FAST at the boundary (`rules/error-handling.md`): sniff the
 * fetched content's magic bytes and reject a binary document with a typed error that
 * points the caller at `POST /v1/documents` (multipart) — the channel that DOES run
 * scanned-document (`ocr_gap`) detection.
 *
 * The `%PDF-` magic survives `res.text()` (its header is ASCII), so the 5-char prefix is a
 * reliable signal regardless of the upstream `Content-Type` (some servers mislabel PDFs).
 */
export function isBinaryDocumentContent(content: string): boolean {
  return content.startsWith('%PDF-');
}

/**
 * Returns a typed 422 Response when the fetched URL content is a binary document that the
 * text-only url ingest cannot process; `undefined` when the content is safe to ingest as
 * text. Shared by `POST /v1/documents/url` and `PUT /v1/documents/:id/url` (DRY).
 */
export function rejectBinaryUrlContent(c: Context, content: string): Response | undefined {
  if (!isBinaryDocumentContent(content)) return undefined;
  return c.json(
    {
      error: 'binary_document_unsupported',
      detail:
        'URL ingest supports text resources only. Upload binary documents (PDF, etc.) ' +
        'via POST /v1/documents (multipart), which runs scanned-document detection.',
    },
    422,
  );
}

/**
 * M11 ingest resolution + async enqueue live in `../ingest/resolve-ingest.js`
 * (M12 T4.1 — shared with the connector sync). This handler-side function maps
 * the typed `IngestOutcome` to the HTTP response the M11 contract expects.
 */
export async function createOrReturnCached(
  c: Context,
  workspaceId: string,
  repository: DocumentsRepository,
  input: CreateDocumentInput,
  queue: PgBoss | undefined,
  afterCreate?: (documentId: string) => Promise<void>,
  emitVersionCreated?: DocumentVersionCreatedEmitter,
  originals?: Originals,
): Promise<Response> {
  if (input.external_id != null && isRestrictedDocumentKey(input.external_id)) {
    return c.json({ error: 'reserved_external_id', detail: 'an external_id cannot start with the id of a connection' }, 422);
  }
  const outcome = await resolveIngest(
    { repository, queue, afterCreate, emitVersionCreated },
    workspaceId,
    input,
  );
  switch (outcome.kind) {
    case 'cached':
      // The same text was sent before, maybe when no storage was set.
      if (input.original_id !== undefined && outcome.document.sha256_hash === input.sha256_hash) {
        await originals?.attachIfNone(workspaceId, outcome.document.id, input.original_id);
      }
      c.header('X-Idempotent', outcome.idempotentHeader);
      return c.json(outcome.document, 200);
    case 'version_bumped':
      c.header('X-Reingest', 'version-bumped');
      return c.json(outcome.document, 202);
    case 'created':
      return c.json(outcome.document, 202);
    case 'deleting_conflict':
      return c.json(
        { error: 'document_deleting', detail: `document ${outcome.documentId} is being deleted; re-ingest refused` },
        409,
      );
    case 'collection_not_found':
      return c.json({ error: 'collection_not_found', id: outcome.collectionId }, 404);
  }
}

/**
 * r4-api-elements (D4): build the `afterCreate` hook that extracts + persists
 * elements for a freshly-created document. Returns undefined when element ingest
 * is not wired (backward compat — existing tests pass no elementIngest).
 */
export function elementAfterCreate(
  deps: DocumentsRoutesDeps,
  workspaceId: string,
  collectionId: string,
  content: string | Uint8Array,
  format: ReturnType<typeof formatFromMime>,
): ((documentId: string) => Promise<void>) | undefined {
  const ei = deps.elementIngest;
  if (ei === undefined) return undefined;
  return async (documentId: string): Promise<void> => {
    await ingestElements(ei, { documentId, workspaceId, collectionId, content, format });
  };
}

/**
 * r4-api-elements T4.2: on content replacement, delete stale elements then
 * re-extract (mirrors the chunk re-ingest already in the PUT paths). Best-effort.
 */
export async function reextractElements(
  deps: Pick<DocumentsRoutesDeps, 'elementIngest'>,
  workspaceId: string,
  documentId: string,
  collectionId: string,
  content: string | Uint8Array,
  format: ReturnType<typeof formatFromMime>,
): Promise<void> {
  const ei = deps.elementIngest;
  if (ei === undefined) return;
  // D4 best-effort: a delete/re-extract hiccup must NEVER turn the 202 into a
  // 500 (ingestElements is already guarded; the delete is guarded here too).
  try {
    await ei.repository.deleteByDocumentId(workspaceId, documentId);
  } catch (err) {
    (ei.logger ?? console).warn?.(`[element-ingest] reextract delete failed for ${documentId}: ${String(err)}`);
    return;
  }
  await ingestElements(ei, { documentId, workspaceId, collectionId, content, format });
}
