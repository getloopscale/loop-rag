/**
 * `/v1/documents` — R4.1.3 async ingest handlers (6 endpoints).
 *
 * Endpoints:
 *  - POST   /v1/documents/raw       — body content; sha256-dedupe; enqueue
 *  - POST   /v1/documents/url       — fetch URL; EC-1 SSRF guard; enqueue
 *  - GET    /v1/documents           — list (optional ?collection_id=)
 *  - GET    /v1/documents/:id       — by id
 *  - PATCH  /v1/documents/:id       — partial update (metadata, status)
 *  - DELETE /v1/documents/:id       — EC-3 status='deleting' + cascade
 *  - POST   /v1/documents/:id/retry — re-enqueue a failed doc (F-arch-3);
 *                                     only status='failed' qualifies (else 422)
 *
 * Absorbed edge cases:
 *  - EC-1 SSRF: POST /url calls `assertPublicUrl` (T2.5) BEFORE fetch.
 *    UrlSafetyError → 422 with {error, reason, url}.
 *  - EC-2 race: POST /raw + /url wrap repo.create() in try/catch on
 *    isUniqueViolation(err, 'documents_collection_sha256_unique') →
 *    re-query via checkContentHash → return 200 X-Idempotent:
 *    cached-via-race-recovery.
 *  - EC-3 DELETE: status transition to 'deleting' BEFORE cascade.
 *    boss.cancel(jobId) OPTIMIZATION DEFERRED — the worker (T4.1)
 *    self-aborts on next per-stage status check; correctness preserved
 *    via state machine. Backlog:
 *    `r4-api-documents-delete-cancel-optimization`.
 *
 * @see ADR D4 + D5 (idempotency on (collection_id, sha256_hash))
 * @see ADR D8 (separate POST /raw vs POST /url)
 * @see EC-1, EC-2, EC-3 absorbed (plan v1.1)
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';
import { z } from 'zod';

import type { formatFromMime} from '../ingest/element-ingest.js';
import { type ElementIngestDeps, ingestElements } from '../ingest/element-ingest.js';
import { FileParseError, fileToText, isSupportedMime, SUPPORTED_MIMES } from '../ingest/file-to-text.js';
import { isCancellable } from '../ingest/ingest-state-machine.js';
import {
  enqueueIngestJob,
  resolveIngest,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { JOB_NAMES } from '../queue/queue.js';
import { createJsonLogger } from '../shared/logger.js';
import { sha256 } from '../shared/sha256-hash.js';
import type { ChunksRepository } from '../store/chunks-store.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type {
  CreateDocumentInput,
  DocumentsRepository,
  UpdateDocumentInput,
} from '../store/documents-store.js';
import {
  assertPublicUrlPinned,
  fetchWithPinnedDns,
  UrlSafetyError,
  type DnsResolver,
  type PinnedUrl,
} from '../webhooks/url-safety.js';

// M11 ingest-robustness constants, the version-created emitter type, and the
// ingest-resolution logic moved to `../ingest/resolve-ingest.js` (M12 T4.1 —
// shared by the HTTP handler + the connector sync). `DocumentVersionCreatedEmitter`
// is re-exported here for backward compatibility with existing importers.
export type { DocumentVersionCreatedEmitter };

/**
 * Supported ingest modes per ADR D9. MVP accepts only 'fast'; 'hi_res' and
 * 'agentic_ocr' are schema-aware but rejected at the handler with 422 until
 * the lib's pipeline.ingest gains those code paths (backlog
 * `r4-api-documents-mode-validation` originally, now absorbed here per
 * F-xval-2 / F-tests-4).
 */
export type IngestMode = 'fast' | 'hi_res' | 'agentic_ocr';
const ALLOWED_MODES: ReadonlySet<IngestMode> = new Set(['fast']);

/**
 * F-dom-4 fix: per-handler body size cap. Raw content beyond this bound
 * is rejected with 413 to prevent memory exhaustion. 10 MB is generous
 * for text/markdown; PDF uploads use POST /url which fetches the
 * remote resource. Operators can override via env var.
 */
// MAX_RAW_CONTENT_BYTES imported from _internal/helpers.ts (T1.8 DRY)
const MAX_FETCH_BYTES = Number(
  process.env['DOCUMENTS_MAX_FETCH_BYTES'] ?? 26_214_400,
); // 25 MB default for fetched URLs

/** Structured logger for URL-fetch failures (issue #68 observability). */
const docLog = createJsonLogger();

// F-wire-5 absorbed: internal-only types (consumed only in this file
// to type request bodies and the handler-deps surface) — drop `export`.
interface PostRawBody {
  readonly collection_id: string;
  readonly name: string;
  readonly content: string;
  readonly mode?: IngestMode;
  readonly idempotency_key?: string | null;
  /** M11 ingest-robustness: caller's stable document id — drives external_id re-ingest. */
  readonly external_id?: string | null;
  readonly metadata?: Record<string, unknown>;
  /** r4-api-elements (D6): opt into structured element extraction (markdown/html). */
  readonly content_format?: 'markdown' | 'html' | 'text';
}

interface PostUrlBody {
  readonly collection_id: string;
  readonly name: string;
  readonly url: string;
  readonly mode?: IngestMode;
  readonly idempotency_key?: string | null;
  /** M11 ingest-robustness: caller's stable document id — drives external_id re-ingest. */
  readonly external_id?: string | null;
  readonly metadata?: Record<string, unknown>;
}

interface DocumentsRoutesDeps {
  readonly repository: DocumentsRepository;
  /** EC-2 (r4-api-documents-file-upload): needed for deleteByDocumentId before re-ingest. */
  readonly chunksRepository?: ChunksRepository;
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
  /** M11 ingest-robustness (ADR D3): emit a signed document.version_created
   * webhook after an external_id re-ingest bumps the version. Wired at the
   * composition root to the signed delivery enqueuer; absent in queue-less mode. */
  readonly emitDocumentVersionCreated?: DocumentVersionCreatedEmitter;
}

// DRY: shared helpers (code review finding #78 + T1.3 CC reduction + T1.8 DRY)
import { MAX_RAW_CONTENT_BYTES, parseOffsetPagination, readJsonBody, tryCancelActiveJob } from './_internal/helpers.js';
// r4-api-openapi-public: OpenAPI route defs co-located to keep documents.ts within budget.
import { documentsRouteDefs } from './documents.routes.js';
// r4-api-elements (D4): element extraction at the document-creation boundary.

/** Zod schema for PATCH /v1/documents/:id — strict rejects unknown fields (T1.4). */
const PatchDocumentSchema = z.object({
  name: z.string().min(1).max(512).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

/** Parse and validate multipart file upload body (CC extraction from POST /documents). */
async function parseMultipartUpload(
  c: Context,
  body: Record<string, unknown>,
): Promise<Response | { collectionId: string; name: string; content: string; hash: string; metadata: Record<string, unknown>; externalId: string | null }> {
  const file = body['file'];
  if (!(file instanceof File)) {
    return c.json({ error: 'invalid_file_field', detail: 'file must be a multipart file upload, not a string' }, 422);
  }
  const collectionId = typeof body['collection_id'] === 'string' ? body['collection_id'] : '';
  if (collectionId === '') return c.json({ error: 'invalid_collection_id' }, 422);

  const mime = file.type || 'application/octet-stream';
  if (!isSupportedMime(mime)) {
    return c.json({ error: 'unsupported_file_type', mime, supported: SUPPORTED_MIMES }, 422);
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_RAW_CONTENT_BYTES) {
    return c.json({ error: 'content_too_large', detail: `file exceeds ${MAX_RAW_CONTENT_BYTES} bytes` }, 413);
  }
  let content: string;
  try {
    content = await fileToText(buf, mime, file.name);
  } catch (err) {
    if (err instanceof FileParseError) return c.json({ error: 'file_parse_error', detail: err.message }, 422);
    throw err;
  }
  if (content.trim().length === 0) {
    return c.json({ error: 'empty_content', detail: 'file produced no text content' }, 422);
  }
  const hash = sha256(content);
  const name = typeof body['name'] === 'string' && body['name'] !== '' ? body['name'] : file.name;
  let metadata: Record<string, unknown> = {};
  if (typeof body['metadata'] === 'string' && body['metadata'] !== '') {
    try {
      metadata = JSON.parse(body['metadata']) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'invalid_metadata', detail: 'metadata field is not valid JSON' }, 422);
    }
  }
  // M11 (review M11-WIRE-07): thread external_id from the multipart form so a
  // re-uploaded file under the same stable external_id version-bumps in place,
  // consistent with the raw + url JSON paths.
  const externalId = typeof body['external_id'] === 'string' && body['external_id'] !== '' ? body['external_id'] : null;
  return { collectionId, name, content, hash, metadata, externalId };
}

function notFound(c: Context, id: string): Response {
  return c.json({ error: 'document_not_found', id }, 404);
}

/**
 * F#15 (code review 2026-06-13): boundary validation for `name`. Returns a
 * 422 Response when invalid, undefined when acceptable. The DocumentSchema
 * invariant is `name: z.string().min(1)` — a missing/blank name must be
 * rejected before persistence, not silently stored.
 */
function validateDocumentName(c: Context, name: unknown): Response | undefined {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return c.json({ error: 'invalid_name', detail: 'name must be a non-empty string' }, 422);
  }
  return undefined;
}

/** F#15: idempotency_key, when present, must be a string (or null/undefined). */
function validateIdempotencyKey(c: Context, key: unknown): Response | undefined {
  if (key !== undefined && key !== null && typeof key !== 'string') {
    return c.json(
      { error: 'invalid_idempotency_key', detail: 'idempotency_key must be a string or null' },
      422,
    );
  }
  return undefined;
}

/**
 * F#13 (code review 2026-06-13): default URL fetch with body-size cap and
 * pinned DNS (anti-rebinding). Extracted from the byte-identical closures in
 * POST /v1/documents/url and PUT /v1/documents/:id/url.
 */
/**
 * Issue #68 — typed boundary error for a failed server-side URL fetch. Mirrors
 * `UrlSafetyError` (webhooks/url-safety.ts): a discriminating `kind` lets the
 * handler map the failure to the correct HTTP status instead of leaking a raw
 * `TypeError: fetch failed` to Hono's onError → 500. `error-handling.md` §2.
 */
export class UrlFetchError extends Error {
  readonly kind: 'network' | 'upstream_status' | 'too_large';
  readonly status: number | undefined;
  readonly detail: string | undefined;
  constructor(kind: 'network' | 'upstream_status' | 'too_large', status?: number, detail?: string) {
    super(`URL fetch failed: ${kind}${status !== undefined ? ` (${status})` : ''}${detail !== undefined ? ` — ${detail}` : ''}`);
    Object.setPrototypeOf(this, UrlFetchError.prototype);
    this.name = 'UrlFetchError';
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

/** The DNS-pinned fetch primitive; injectable so `fetchPinned` is unit-testable without network. */
type PinnedFetch = (pinned: PinnedUrl, init: RequestInit | undefined, resolver: DnsResolver | undefined) => Promise<Response>;

export async function fetchPinned(
  pinned: PinnedUrl,
  maxBytes: number,
  dnsResolver?: DnsResolver,
  fetchImpl: PinnedFetch = fetchWithPinnedDns,
): Promise<string> {
  // audit #1: pass the handler's resolver so redirect re-validation uses the
  // same DNS view as the initial assertPublicUrlPinned check.
  const res = await fetchImpl(pinned, undefined, dnsResolver);
  if (!res.ok) throw new UrlFetchError('upstream_status', res.status, `upstream returned ${res.status}`);
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    throw new UrlFetchError('too_large', undefined, `body exceeds ${maxBytes} bytes`);
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new UrlFetchError('too_large', undefined, `content exceeds ${maxBytes} bytes`);
  }
  return text;
}

/**
 * Single fetch entry for the URL-ingest handlers: runs the injected `fetcher`
 * (test seam) or the DNS-pinned `fetchPinned`, and converts ANY thrown error
 * into a typed `UrlFetchError` (a network/undici rejection → `kind: 'network'`).
 * The handlers wrap this in `try/catch(UrlFetchError)` — a failing upstream can
 * never become an unhandled 500 (issue #68). DRY: replaces the duplicated
 * `deps.fetcher ? … : fetchPinned(…)` branch at both call-sites.
 */
export async function fetchDocumentContent(
  fetcher: ((url: string) => Promise<string>) | undefined,
  pinned: PinnedUrl,
  safeUrl: URL,
  maxBytes: number,
  dnsResolver?: DnsResolver,
): Promise<string> {
  try {
    return fetcher ? await fetcher(safeUrl.toString()) : await fetchPinned(pinned, maxBytes, dnsResolver);
  } catch (err) {
    if (err instanceof UrlFetchError) throw err;
    throw new UrlFetchError('network', undefined, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Map a `UrlFetchError` to the typed HTTP response (issue #68). Shared by both
 * URL handlers. Logs the failure with context server-side (error-handling.md §3
 * step 5) so a `network`-coerced failure stays diagnosable even though the raw
 * inner message is NOT echoed to the client (opaque, mirrors app.onError).
 */
function urlFetchErrorResponse(c: Context, err: UrlFetchError, safeUrl: URL): Response {
  docLog.warn(
    { url: safeUrl.toString(), kind: err.kind, upstream_status: err.status, detail: err.detail },
    'documents.url.fetch_failed',
  );
  if (err.kind === 'too_large') {
    return c.json({ error: 'url_content_too_large', detail: err.detail }, 413);
  }
  // `upstream_status`/`too_large` details are controlled strings and safe to
  // return; a `network` detail is a raw inner error message → keep it opaque.
  const detail = err.kind === 'upstream_status' ? err.detail : 'the source URL could not be fetched';
  return c.json(
    { error: 'url_fetch_failed', ...(err.status !== undefined ? { upstream_status: err.status } : {}), detail },
    502,
  );
}

function queueUnavailable(c: Context): Response {
  return c.json(
    {
      error: 'queue_unavailable',
      detail: 'LOOPKNOWLEDGE_PG_URI not set — async ingest queue is not configured',
    },
    503,
  );
}

/**
 * M11 ingest resolution + async enqueue live in `../ingest/resolve-ingest.js`
 * (M12 T4.1 — shared with the connector sync). This handler-side function maps
 * the typed `IngestOutcome` to the HTTP response the M11 contract expects.
 */
async function createOrReturnCached(
  c: Context,
  workspaceId: string,
  repository: DocumentsRepository,
  input: CreateDocumentInput,
  queue: PgBoss | undefined,
  afterCreate?: (documentId: string) => Promise<void>,
  emitVersionCreated?: DocumentVersionCreatedEmitter,
  chunksRepository?: ChunksRepository,
): Promise<Response> {
  const outcome = await resolveIngest(
    { repository, queue, chunksRepository, afterCreate, emitVersionCreated },
    workspaceId,
    input,
  );
  switch (outcome.kind) {
    case 'cached':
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
function elementAfterCreate(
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
async function reextractElements(
  deps: DocumentsRoutesDeps,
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

export function registerDocumentsRoutes(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
  for (const def of documentsRouteDefs) app.openAPIRegistry.registerPath(def);

  app.post('/v1/documents/raw', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<PostRawBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    // F#15 (code review 2026-06-13): validate name at the boundary. The
    // DocumentSchema invariant is name: z.string().min(1); persisting an
    // undefined/blank name created documents that violate the contract.
    const nameErr = validateDocumentName(c, body.name);
    if (nameErr !== undefined) return nameErr;
    const idemErr = validateIdempotencyKey(c, body.idempotency_key);
    if (idemErr !== undefined) return idemErr;
    if (typeof body.content !== 'string') {
      return c.json({ error: 'invalid_content', detail: 'content must be a string' }, 422);
    }
    // F-dom-pipe-NEW-1 absorbed (re-review HIGH): reject empty content
    // BEFORE enqueuing — otherwise the worker would silently transition
    // the doc to status='ready' with 0 chunks/0 embeddings (re-creating
    // the placeholder fake-ready failure mode that plan Risk 7 was
    // closing). Honest 422 at the boundary is cheaper than the
    // alternative defense-in-depth chunkStage zero-fragment guard in the
    // worker (which still belongs there as a backstop — see
    // worker-stage-executor.ts).
    //
    // F-dom-pipe-PASS2-1 absorbed (re-review v1.5 MEDIUM): trim BEFORE
    // length check so whitespace-only payloads (e.g., '   ', '\n\n')
    // are also rejected. Without this, the recursive-character-chunker
    // emits 1 whitespace fragment → worker accepts it → status='ready'
    // with 1 useless chunk — a smaller-blast-radius fake-ready
    // remnant. Honest semantics: "content must be non-empty" means
    // content with no real characters, not just zero-length.
    if (body.content.trim().length === 0) {
      return c.json(
        { error: 'empty_content', detail: 'content must be non-empty (whitespace-only is empty)' },
        422,
      );
    }
    // F-dom-4 fix: enforce body size cap before SHA256 compute
    if (Buffer.byteLength(body.content, 'utf8') > MAX_RAW_CONTENT_BYTES) {
      return c.json(
        {
          error: 'content_too_large',
          detail: `content exceeds ${MAX_RAW_CONTENT_BYTES} bytes (configure via DOCUMENTS_MAX_RAW_CONTENT_BYTES env)`,
        },
        413,
      );
    }
    // F-xval-2 / F-tests-4 fix: mode validation per ADR D9
    const mode: IngestMode = body.mode ?? 'fast';
    if (!ALLOWED_MODES.has(mode)) {
      return c.json(
        { error: 'mode_not_supported', mode, supported: Array.from(ALLOWED_MODES) },
        422,
      );
    }
    const hash = sha256(body.content);
    // r4-api-worker-pipeline-wiring: persist raw_content in metadata so
    // the worker's parseStage can read it. Bounded by MAX_RAW_CONTENT_BYTES
    // (10 MiB) — large content -> memory pressure tracked in backlog
    // r4-api-documents-blob-storage (CLAUDE.md #9 deferred).
    const callerMetadata =
      body.metadata !== undefined && typeof body.metadata === 'object'
        ? body.metadata
        : {};
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'raw',
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      external_id: body.external_id ?? null,
      metadata: { ...callerMetadata, raw_content: body.content },
    };
    // r4-api-elements (D6): POST /raw defaults to 'text'; opt into structure via content_format.
    const rawFormat = body.content_format ?? 'text';
    return createOrReturnCached(
      c, getPrincipal(c).workspaceId, deps.repository, input, deps.queue,
      elementAfterCreate(deps, getPrincipal(c).workspaceId, body.collection_id, body.content, rawFormat),
      deps.emitDocumentVersionCreated,
      deps.chunksRepository,
    );
  });

  app.post('/v1/documents/url', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<PostUrlBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    // F#15 (code review 2026-06-13): validate name + idempotency_key at boundary.
    const nameErr = validateDocumentName(c, body.name);
    if (nameErr !== undefined) return nameErr;
    const idemErr = validateIdempotencyKey(c, body.idempotency_key);
    if (idemErr !== undefined) return idemErr;
    if (typeof body.url !== 'string') {
      return c.json({ error: 'invalid_url', detail: 'url must be a string' }, 422);
    }
    // F-xval-2 / F-tests-4 fix: mode validation per ADR D9
    const mode: IngestMode = body.mode ?? 'fast';
    if (!ALLOWED_MODES.has(mode)) {
      return c.json(
        { error: 'mode_not_supported', mode, supported: Array.from(ALLOWED_MODES) },
        422,
      );
    }

    // EC-1: SSRF guard BEFORE fetch — pinned DNS to prevent TOCTOU rebinding
    let pinned: PinnedUrl;
    try {
      pinned = await assertPublicUrlPinned(body.url, deps.dnsResolver);
    } catch (err) {
      if (err instanceof UrlSafetyError) {
        return c.json({ error: 'url_unsafe', reason: err.reason, url: body.url }, 422);
      }
      throw err;
    }
    // F-dom-10 fix: strip URL userinfo before persisting source_uri
    const safeUrl = pinned.url;
    safeUrl.username = '';
    safeUrl.password = '';

    // Issue #68: a failing upstream fetch is a typed error (502/413), never an
    // unhandled 500. Truly unexpected errors still fail loud (re-thrown).
    let content: string;
    try {
      content = await fetchDocumentContent(deps.fetcher, pinned, safeUrl, MAX_FETCH_BYTES, deps.dnsResolver);
    } catch (err) {
      // fetchDocumentContent only throws UrlFetchError; `throw err` is defensive
      // fail-loud in case the try body grows a non-fetch statement later.
      if (err instanceof UrlFetchError) return urlFetchErrorResponse(c, err, safeUrl);
      throw err;
    }
    const hash = sha256(content);
    // F#2 (code review 2026-06-13): persist the already-fetched content as
    // metadata.raw_content (mirrors POST /raw + PUT /url) so the default
    // worker can parse a source_type='url' doc without re-fetching. Without
    // this the worker rejected every URL ingest job and the doc → failed.
    const callerMetadata =
      body.metadata !== undefined && typeof body.metadata === 'object' ? body.metadata : {};
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'url',
      source_uri: safeUrl.toString(),
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      external_id: body.external_id ?? null,
      metadata: { ...callerMetadata, raw_content: content },
    };
    // r4-api-elements (D4/D6): URL content is fetched as text → char_index elements.
    return createOrReturnCached(
      c, getPrincipal(c).workspaceId, deps.repository, input, deps.queue,
      elementAfterCreate(deps, getPrincipal(c).workspaceId, body.collection_id, content, 'text'),
      deps.emitDocumentVersionCreated,
      deps.chunksRepository,
    );
  });

  app.get('/v1/documents', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    const { limit, offset } = parseOffsetPagination(c.req.query('limit'), c.req.query('offset'));
    const items = await deps.repository.list(
      getPrincipal(c).workspaceId,
      collectionId === undefined ? undefined : { collection_id: collectionId },
    );
    const total = items.length;
    const paginated = items.slice(offset, offset + limit);
    c.header('X-Total-Count', String(total));
    return c.json({ items: paginated }, 200);
  });

  app.get('/v1/documents/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);
    return c.json(doc, 200);
  });

  app.patch('/v1/documents/:id', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    let body: UpdateDocumentInput;
    try {
      // Zod .strict() rejects unknown fields; output keys match UpdateDocumentInput
      body = await readJsonBody(c, PatchDocumentSchema) as UpdateDocumentInput;
    } catch (err) {
      return c.json({ error: 'validation_error', details: (err as { zodErrors?: unknown }).zodErrors }, 422);
    }
    const updated = await deps.repository.update(getPrincipal(c).workspaceId, id, body);
    if (updated === undefined) return notFound(c, id);
    return c.json(updated, 200);
  });

  app.delete('/v1/documents/:id', requireScopeOnPrincipal('rag:delete'), async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);

    const cancellable = isCancellable(doc.status);

    // F-arch-2 / F-pipe-7 fix: cancel in-flight pg-boss job BEFORE the
    // atomic delete. Best-effort: failure to cancel does NOT block the
    // delete (state-machine + worker self-abort still preserve
    // correctness). Job id stored in metadata.job_id by enqueueIngestJob.
    if (cancellable && deps.queue !== undefined) {
      const rawJobId = doc.metadata['job_id'];
      const jobId = typeof rawJobId === 'string' ? rawJobId : undefined;
      if (jobId !== undefined) {
        try {
          // pg-boss v10 cancel signature: cancel(name, id)
          await deps.queue.cancel(JOB_NAMES.INGEST_DOCUMENT, jobId);
        } catch {
          // best-effort: log + continue with delete
        }
      }
    }

    // EC-3 + F-db-2 fix: atomic transition + delete via deleteAtomic.
    const ok = await deps.repository.deleteAtomic(getPrincipal(c).workspaceId, id, cancellable);
    if (!ok) return notFound(c, id);
    // M9: the corpus shrank → bump the collection epoch so cached answers that
    // may reference the deleted document are invalidated. Fail-soft.
    if (deps.collectionsRepo !== undefined) {
      await deps.collectionsRepo
        .bumpCacheEpoch(getPrincipal(c).workspaceId, doc.collection_id)
        .catch(() => undefined);
    }
    return c.body(null, 204);
  });

  // F-arch-3 fix: POST /v1/documents/:id/retry — re-enqueue a job for the
  // failed doc; worker reads checkpoints + skips completed stages
  // (F-arch-4 fix in worker.ts). Only doc.status='failed' qualifies for
  // retry; other states return 422.
  app.post('/v1/documents/:id/retry', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);
    if (doc.status !== 'failed') {
      return c.json(
        {
          error: 'not_retryable',
          status: doc.status,
          detail: 'only documents in status=failed can be retried',
        },
        422,
      );
    }
    // Transition failed → ??? : not allowed by STRICT state machine.
    // Per ADR D6 retry semantics, the doc is "resurrected" to processing
    // (skipping pending since the doc already exists). The state machine
    // does not declare this transition; the retry endpoint owns the
    // exception and writes directly. Worker on pickup reads checkpoints
    // and skips completed stages.
    await deps.repository.update(getPrincipal(c).workspaceId, id, { status: 'processing' });
    await enqueueIngestJob(getPrincipal(c).workspaceId, deps.queue, deps.repository, doc);
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return c.json(updated, 202);
  });

  // ── r4-api-documents-file-upload T1.2: POST /v1/documents (multipart) ──

  app.post('/v1/documents', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await c.req.parseBody();

    const parsed = await parseMultipartUpload(c, body);
    if (parsed instanceof Response) return parsed;

    const input: CreateDocumentInput = {
      collection_id: parsed.collectionId,
      name: parsed.name,
      source_type: 'raw',
      sha256_hash: parsed.hash,
      external_id: parsed.externalId,
      metadata: { ...parsed.metadata, raw_content: parsed.content },
    };
    // r4-api-elements (D4): multipart content is already flattened to text by
    // fileToText (above), and unpdf's extractText (used there for PDF) cannot
    // coexist with getDocumentProxy in the same request (pdfjs worker
    // DataCloneError) — so multipart extracts char_index over the parsed text.
    // PDF bbox is delivered by the PdfElementExtractor used standalone
    // (getDocumentProxy only); bbox-via-multipart-ingest is deferred — backlog
    // r4-api-elements-pdf-bbox-ingest-unpdf-worker.
    return createOrReturnCached(
      c, getPrincipal(c).workspaceId, deps.repository, input, deps.queue,
      elementAfterCreate(deps, getPrincipal(c).workspaceId, parsed.collectionId, parsed.content, 'text'),
      deps.emitDocumentVersionCreated,
      deps.chunksRepository,
    );
  });

  // ── r4-api-documents-file-upload T2.1: PUT /v1/documents/:id/raw ──

  app.put('/v1/documents/:id/raw', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);

    const body = await readJsonBody<{ content?: string; content_format?: 'markdown' | 'html' | 'text' }>(c);
    if (typeof body.content !== 'string' || body.content.trim().length === 0) {
      return c.json({ error: 'invalid_content', detail: 'content must be a non-empty string' }, 422);
    }
    if (Buffer.byteLength(body.content, 'utf8') > MAX_RAW_CONTENT_BYTES) {
      return c.json(
        { error: 'content_too_large', detail: `content exceeds ${MAX_RAW_CONTENT_BYTES} bytes` },
        413,
      );
    }

    // T1.6 idempotency guard: if doc is already pending/processing, a concurrent
    // PUT already enqueued an ingest job. Skip to avoid redundant jobs.
    // Last-write-wins: the update() below still fires (PG uses FOR UPDATE),
    // but we don't double-enqueue. Per grill put-raw-race-transaction Q2.
    const skipEnqueue = doc.status === 'pending' || doc.status === 'processing';

    // EC-3: cancel active job if doc is processing (DRY via tryCancelActiveJob)
    const cancelErr = await tryCancelActiveJob(c, doc.status, doc.metadata, deps.queue);
    if (cancelErr !== undefined) return cancelErr;

    // EC-2: delete old chunks before re-ingest
    if (deps.chunksRepository !== undefined) await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
    await deps.repository.update(getPrincipal(c).workspaceId, id, {
      status: 'pending',
      metadata: { ...doc.metadata, raw_content: body.content },
    });
    if (!skipEnqueue) {
      const pending = await deps.repository.get(getPrincipal(c).workspaceId, id);
      if (pending !== undefined) {
        await enqueueIngestJob(getPrincipal(c).workspaceId, deps.queue, deps.repository, pending);
      }
    }
    // T4.2: replace stale elements with a fresh extraction over the new content.
    await reextractElements(deps, getPrincipal(c).workspaceId, id, doc.collection_id, body.content, body.content_format ?? 'text');
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return c.json(updated, 202);
  });

  // ── r4-api-documents-file-upload T2.2: PUT /v1/documents/:id/url ──

  app.put('/v1/documents/:id/url', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);

    const body = await readJsonBody<{ url?: string }>(c);
    if (typeof body.url !== 'string' || body.url === '') {
      return c.json({ error: 'invalid_url', detail: 'url must be a non-empty string' }, 422);
    }

    // T1.6 idempotency guard (same as PUT /raw — see grill Q2)
    const skipEnqueue = doc.status === 'pending' || doc.status === 'processing';

    // SSRF guard — pinned DNS (T1.6: keep pinnedResult in scope for fetcher)
    let pinned: PinnedUrl;
    try {
      pinned = await assertPublicUrlPinned(body.url, deps.dnsResolver);
    } catch (err) {
      if (err instanceof UrlSafetyError) {
        return c.json({ error: 'url_unsafe', reason: err.reason, url: body.url }, 422);
      }
      throw err;
    }
    const safeUrl = pinned.url;
    safeUrl.username = '';
    safeUrl.password = '';

    // EC-3: cancel active job (DRY via tryCancelActiveJob)
    const cancelErr2 = await tryCancelActiveJob(c, doc.status, doc.metadata, deps.queue);
    if (cancelErr2 !== undefined) return cancelErr2;

    // Issue #68: a failing upstream fetch is a typed error (502/413), never an
    // unhandled 500. Truly unexpected errors still fail loud (re-thrown).
    let content: string;
    try {
      content = await fetchDocumentContent(deps.fetcher, pinned, safeUrl, MAX_FETCH_BYTES, deps.dnsResolver);
    } catch (err) {
      // fetchDocumentContent only throws UrlFetchError; `throw err` is defensive
      // fail-loud in case the try body grows a non-fetch statement later.
      if (err instanceof UrlFetchError) return urlFetchErrorResponse(c, err, safeUrl);
      throw err;
    }

    // EC-2: delete old chunks before re-ingest
    if (deps.chunksRepository !== undefined) await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
    await deps.repository.update(getPrincipal(c).workspaceId, id, {
      status: 'pending',
      source_uri: safeUrl.toString(),
      metadata: { ...doc.metadata, raw_content: content },
    });
    if (!skipEnqueue) {
      const pending = await deps.repository.get(getPrincipal(c).workspaceId, id);
      if (pending !== undefined) {
        await enqueueIngestJob(getPrincipal(c).workspaceId, deps.queue, deps.repository, pending);
      }
    }
    // T4.2: re-extract elements over the freshly-fetched content.
    await reextractElements(deps, getPrincipal(c).workspaceId, id, doc.collection_id, content, 'text');
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return c.json(updated, 202);
  });
}
