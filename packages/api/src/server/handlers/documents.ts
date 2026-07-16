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
import { VideoModeSchema } from 'looprag/contract/document';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';
import { z } from 'zod';

import type { formatFromMime} from '../ingest/element-ingest.js';
import { type ElementIngestDeps, ingestElements } from '../ingest/element-ingest.js';
import { FileParseError, fileToChunks, fileToText, isHiResMime, isSupportedMime, mimeToContentType, SUPPORTED_MIMES, videoLoaderMapFor } from '../ingest/file-to-text.js';
import { isCancellable } from '../ingest/ingest-state-machine.js';
import { detectPdfOcrGap } from '../ingest/ocr-gap.js';
import {
  enqueueIngestJob,
  resolveIngest,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { JOB_NAMES } from '../queue/queue.js';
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
 * F-dom-4 fix: per-handler body size cap. Raw content beyond this bound
 * is rejected with 413 to prevent memory exhaustion. 10 MB is generous
 * for text/markdown; PDF uploads use POST /url which fetches the
 * remote resource. Operators can override via env var.
 */
// MAX_RAW_CONTENT_BYTES imported from _internal/helpers.ts (T1.8 DRY)
const MAX_FETCH_BYTES = Number(
  process.env['DOCUMENTS_MAX_FETCH_BYTES'] ?? 26_214_400,
); // 25 MB default for fetched URLs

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
import {
  MAX_RAW_CONTENT_BYTES,
  documentConflict,
  documentDeleting,
  enqueueFreshIngestJob,
  observedJobId,
  parseOffsetPagination,
  readJsonBody,
  reingestMetadata,
  tryCancelActiveJob,
} from './_internal/helpers.js';
// issue #68: URL-fetch typed-error boundary (extracted for SRP + file-size budget).
import { fetchDocumentContent, UrlFetchError, urlFetchErrorResponse } from './documents-url-fetch.js';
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
): Promise<Response | { collectionId: string; name: string; content: string; hash: string; metadata: Record<string, unknown>; externalId: string | null; contentType: string }> {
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
  // ROADMAP-v2 M2 — optional video processing mode (audio_only|video_only|audio_video),
  // threaded into fileToText's loaderMap seam. Only honored for video MIMEs; a video
  // upload with no mode defaults to `audio_video`.
  let videoLoaderOverride: ReturnType<typeof videoLoaderMapFor> | undefined;
  if (typeof body['video_mode'] === 'string' && body['video_mode'] !== '') {
    const parsedMode = VideoModeSchema.safeParse(body['video_mode']);
    if (!parsedMode.success) {
      return c.json(
        { error: 'invalid_video_mode', detail: 'video_mode must be audio_only, video_only, or audio_video' },
        422,
      );
    }
    if (mimeToContentType(mime) === 'video') {
      videoLoaderOverride = videoLoaderMapFor(mime, parsedMode.data);
    }
  }
  // ROADMAP-v2 M4 — resolve the ingest tier (default `fast`). Accept BOTH the multipart
  // `ingest_mode` form field and the `mode` alias (F-1 cross-surface consistency). EC-2: a
  // present-but-invalid value (unknown string / object form) → 422 before any loader runs.
  const ingestMode = resolveIngestMode(body['ingest_mode'] ?? body['mode']);
  if (ingestMode === null) {
    return c.json(
      { error: 'invalid_ingest_mode', detail: 'ingest_mode must be fast or hi_res' },
      422,
    );
  }
  let content: string;
  // ROADMAP-v2 M3/M4 — a hi-res MIME (office/pdf) is HETEROGENEOUS (text + table + image).
  // Only in the `hi_res` tier do we run the structured extraction (fileToChunks) + persist the
  // chunks for the worker to replay. In `fast` (default) the loader takes the text-only path
  // (fileToText → textOnly loaders, no OCR) so latency matches the pre-M3 path (EC-1: a
  // non-hi-res MIME with `hi_res` simply falls through to fileToText — never an error).
  let loadedChunksJson: string | undefined;
  try {
    if (ingestMode === 'hi_res' && isHiResMime(mime)) {
      const chunks = await fileToChunks(buf, mime, file.name);
      content = chunks.map((ch) => ch.text).join('\n');
      loadedChunksJson = JSON.stringify(chunks);
    } else {
      content = await fileToText(buf, mime, file.name, videoLoaderOverride);
    }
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
  // SECURITY (M4 review M4-DOM-01) — `loaded_chunks` and `ingest_mode` are server-owned:
  // strip any caller-supplied values from the parsed multipart metadata BEFORE setting the
  // real ones, so a caller cannot smuggle attacker-chosen structured chunks (content_type,
  // table text) that the worker's replay loader would trust in `fast` mode.
  delete metadata['loaded_chunks'];
  delete metadata['ingest_mode'];
  // #103 — `ocr_gap` is server-authoritative; strip any caller-supplied value.
  delete metadata['ocr_gap'];
  // Attach the structured chunks (hi-res only) so the worker's replay loader
  // reconstructs per-chunk modality instead of re-parsing flattened text.
  if (loadedChunksJson !== undefined) metadata['loaded_chunks'] = loadedChunksJson;
  // M4 — persist the resolved tier for auditability/metering (D4/D5).
  metadata['ingest_mode'] = ingestMode;
  // #103 — flag image-only / scanned PDFs (extracted text far below the page count)
  // so a scanned PDF is never a silent title-only success. Fail-soft (D2): detection
  // never fails the ingest. Remediation: the docling-OCR opt-in (LOOPKNOWLEDGE_DOCLING_URL +
  // ingest_mode=hi_res).
  if (await detectPdfOcrGap({ mime, buf, text: content })) {
    metadata['ocr_gap'] = true;
    // eslint-disable-next-line no-console -- structured stderr signal; the gap must not be silent
    console.error(
      `[ingest] ocr_gap detected (${file.name}): image-only PDF — body not extracted; enable docling-OCR (LOOPKNOWLEDGE_DOCLING_URL + ingest_mode=hi_res) to OCR it`,
    );
  }
  // M11 (review M11-WIRE-07): thread external_id from the multipart form so a
  // re-uploaded file under the same stable external_id version-bumps in place,
  // consistent with the raw + url JSON paths.
  const externalId = typeof body['external_id'] === 'string' && body['external_id'] !== '' ? body['external_id'] : null;
  // ROADMAP-v2 M0 — derive modality from the upload MIME so the worker can tag
  // chunks (a real image upload lands content_type='image', not 'text').
  const contentType = mimeToContentType(mime);
  return { collectionId, name, content, hash, metadata, externalId, contentType };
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
    // M4 (review F-1) — unified tier resolution across ALL surfaces via resolveIngestMode
    // (default fast; null → 422 invalid_ingest_mode for unknown/object/agentic_ocr values).
    const mode = resolveIngestMode(body.mode);
    if (mode === null) {
      return c.json({ error: 'invalid_ingest_mode', detail: 'mode must be fast or hi_res' }, 422);
    }
    const hash = sha256(body.content);
    // r4-api-worker-pipeline-wiring: persist raw_content in metadata so
    // the worker's parseStage can read it. Bounded by MAX_RAW_CONTENT_BYTES
    // (10 MiB) — large content -> memory pressure tracked in backlog
    // r4-api-documents-blob-storage (CLAUDE.md #9 deferred).
    const callerMetadata: Record<string, unknown> =
      body.metadata !== undefined && typeof body.metadata === 'object'
        ? { ...body.metadata }
        : {};
    // #103 — `ocr_gap` is a server-authoritative ingest signal; never caller-set.
    delete callerMetadata['ocr_gap'];
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'raw',
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      external_id: body.external_id ?? null,
      // Issue #117: corpus byte length (UTF-8) so M7 scale reports non-zero size.
      size_bytes: Buffer.byteLength(body.content, 'utf8'),
      // M4 — persist the tier (raw/url are text, so the tier is a no-op for output but recorded).
      metadata: { ...callerMetadata, raw_content: body.content, ingest_mode: mode },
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
    // M4 (review F-1) — unified tier resolution across ALL surfaces via resolveIngestMode
    // (default fast; null → 422 invalid_ingest_mode for unknown/object/agentic_ocr values).
    const mode = resolveIngestMode(body.mode);
    if (mode === null) {
      return c.json({ error: 'invalid_ingest_mode', detail: 'mode must be fast or hi_res' }, 422);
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
    const callerMetadata: Record<string, unknown> =
      body.metadata !== undefined && typeof body.metadata === 'object' ? { ...body.metadata } : {};
    // #103 — `ocr_gap` is a server-authoritative ingest signal; never caller-set.
    delete callerMetadata['ocr_gap'];
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'url',
      source_uri: safeUrl.toString(),
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      external_id: body.external_id ?? null,
      // Issue #117: corpus byte length (UTF-8) so M7 scale reports non-zero size.
      size_bytes: Buffer.byteLength(content, 'utf8'),
      // M4 — persist the tier (url content is text; tier recorded for auditability).
      metadata: { ...callerMetadata, raw_content: content, ingest_mode: mode },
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
    // #103 — `ocr_gap` is a server-authoritative ingest signal; a PATCH must not set or
    // clear it (only ingest detection owns it).
    if (body.metadata !== undefined) delete body.metadata['ocr_gap'];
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
      // Issue #117: corpus byte length (UTF-8) of the extracted text so M7 scale reports non-zero size.
      size_bytes: Buffer.byteLength(parsed.content, 'utf8'),
      // ROADMAP-v2 M0 — persist the upload modality alongside raw_content so the
      // worker tags chunks (`content_type='image'` for an image upload).
      metadata: { ...parsed.metadata, raw_content: parsed.content, content_type: parsed.contentType },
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
    // Issue #74 (EC-1): fail-fast reject a doc being deleted — `deleting→pending`
    // is (correctly) forbidden by the state machine, so validate the boundary
    // here and return a typed 409 rather than letting the CAS transition-throw
    // escape as a 500.
    if (doc.status === 'deleting') return documentDeleting(c, id);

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

    // Issue #71: optimistic compare-and-set. Write ONLY while the row still
    // matches the (status, job_id) we observed above; a concurrent re-ingest
    // that already flipped the row loses the CAS and gets 409 (never
    // double-enqueues / clobbers job_id). The winner is safe to cancel the
    // observed job + delete chunks + enqueue — the CAS proved it was current.
    const outcome = await deps.repository.updateIfUnchanged(
      getPrincipal(c).workspaceId,
      id,
      // ROADMAP-v2 M0 — reset modality: a raw (text) re-ingest of a doc previously
      // uploaded as another modality must re-tag chunks as `text` (override the stale
      // metadata.content_type), not keep the old `image`.
      { status: 'pending', metadata: reingestMetadata(doc.metadata, { raw_content: body.content, content_type: 'text' }) },
      { status: doc.status, jobId: observedJobId(doc.metadata) },
    );
    if (outcome.outcome === 'not_found') return notFound(c, id);
    if (outcome.outcome === 'conflict') return documentConflict(c, id);

    // EC-3: best-effort cancel the (now-confirmed-current) active job. #74
    // (CONC-02): a cancel failure never strands the doc — we always enqueue
    // below and the stale job fences itself out (worker #74).
    await tryCancelActiveJob(doc.status, doc.metadata, deps.queue);

    // EC-2: delete old chunks before re-ingest
    if (deps.chunksRepository !== undefined) await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
    // Issue #74: ALWAYS enqueue a fresh job. The winning re-ingest reset the doc
    // to `pending` and cancelled any prior job (above), so exactly one fresh job
    // is required — the old `skipEnqueue` optimization (pre-#70) stranded
    // pending/processing docs once #70 started cancelling their in-flight job.
    await enqueueFreshIngestJob(c, deps.repository, deps.queue, id);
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
    // Issue #74 (EC-1): fail-fast reject a doc being deleted (see PUT /raw).
    if (doc.status === 'deleting') return documentDeleting(c, id);

    const body = await readJsonBody<{ url?: string }>(c);
    if (typeof body.url !== 'string' || body.url === '') {
      return c.json({ error: 'invalid_url', detail: 'url must be a non-empty string' }, 422);
    }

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

    // Issue #71 + #70: the CAS runs ONLY after the fetch succeeds — a failed
    // fetch (502 above) returns before any mutation, and only the CAS winner
    // proceeds to cancel/delete/enqueue. A concurrent re-ingest loser gets 409
    // (fetch-first, CAS-second, cancel-after-CAS — preserves #68 + #70).
    const outcome = await deps.repository.updateIfUnchanged(
      getPrincipal(c).workspaceId,
      id,
      // ROADMAP-v2 M0 — url re-ingest is text; reset modality to `text` (override any stale value).
      { status: 'pending', source_uri: safeUrl.toString(), metadata: reingestMetadata(doc.metadata, { raw_content: content, content_type: 'text' }) },
      { status: doc.status, jobId: observedJobId(doc.metadata) },
    );
    if (outcome.outcome === 'not_found') return notFound(c, id);
    if (outcome.outcome === 'conflict') return documentConflict(c, id);

    // EC-3 + issue #70: best-effort cancel the (now-confirmed-current) active
    // job (see PUT /raw — #74 CONC-02: a cancel failure never strands the doc).
    await tryCancelActiveJob(doc.status, doc.metadata, deps.queue);

    // EC-2: delete old chunks before re-ingest
    if (deps.chunksRepository !== undefined) await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
    // Issue #74: always enqueue one fresh job (see PUT /raw for the rationale).
    await enqueueFreshIngestJob(c, deps.repository, deps.queue, id);
    // T4.2: re-extract elements over the freshly-fetched content.
    await reextractElements(deps, getPrincipal(c).workspaceId, id, doc.collection_id, content, 'text');
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return c.json(updated, 202);
  });
}
