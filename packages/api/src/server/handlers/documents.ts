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
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { isForeignKeyViolation, isUniqueViolation } from '../persistence/pg-errors.js';
import { INGEST_SEND_OPTIONS, JOB_NAMES } from '../queue/queue.js';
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

const reingestLog = createJsonLogger();

const SHA256_IDX_NAME = 'documents_collection_sha256_unique';
const IDEMPOTENCY_IDX_NAME = 'documents_collection_idempotency_unique';
/** M11 ingest-robustness (ADR D2): load-bearing — external_id re-ingest race recovery. */
const EXTERNAL_ID_IDX_NAME = 'documents_collection_external_id_unique';

/**
 * M11 ingest-robustness (ADR D3): fire-and-forget emitter for the
 * `document.version_created` webhook. Injected at the composition root (wired
 * to the signed delivery enqueuer). Optional so unit tests + queue-less mode
 * skip emission. A failure inside the emitter is swallowed by the emitter
 * itself (best-effort delivery per ADR D3) — the version bump still returns 200.
 */
export type DocumentVersionCreatedEmitter = (args: {
  readonly workspaceId: string;
  readonly documentId: string;
  readonly collection: string;
  readonly version: number;
}) => Promise<void>;
const COLLECTION_FK_NAME = 'documents_collection_id_collections_id_fk';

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
async function fetchPinned(
  pinned: PinnedUrl,
  maxBytes: number,
  dnsResolver?: DnsResolver,
): Promise<string> {
  // audit #1: pass the handler's resolver so redirect re-validation uses the
  // same DNS view as the initial assertPublicUrlPinned check.
  const res = await fetchWithPinnedDns(pinned, undefined, dnsResolver);
  if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    throw new Error(`fetch body exceeds ${maxBytes} bytes`);
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`fetched content exceeds ${maxBytes} bytes`);
  }
  return text;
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
 * F-arch-2 / F-pipe-7 fix: enqueue the ingest job AND persist the returned
 * job id into the document's metadata so the DELETE handler can later
 * call `queue.cancel(jobId)` to abort an in-flight worker BEFORE cascade.
 * Without this, the boss.cancel optimization absorbed in EC-3 v1.1 has
 * nowhere to read the job id from.
 */
async function enqueueIngestJob(
  workspaceId: string,
  queue: PgBoss,
  repository: DocumentsRepository,
  doc: { id: string; metadata: Readonly<Record<string, unknown>> },
): Promise<void> {
  const jobId = await queue.send(
    JOB_NAMES.INGEST_DOCUMENT,
    // r4-api-workspace-isolation: the worker is a system actor with no HTTP
    // request, so the job carries the owning workspace for repository scoping.
    { doc_id: doc.id, workspace_id: workspaceId },
    INGEST_SEND_OPTIONS,
  );
  if (typeof jobId === 'string' && jobId !== '') {
    await repository.update(workspaceId, doc.id, {
      metadata: { ...doc.metadata, job_id: jobId },
    });
  }
}

/**
 * M11 ingest-robustness (ADR D2): update an existing document in place on an
 * external_id re-ingest whose content differs — DELETE the old chunks (so the
 * worker regenerates chunks + embeddings for the NEW content; without this the
 * embedding upsert's ON CONFLICT DO NOTHING would keep vectors for the old
 * text → a silent retrieval-correctness bug), bump `version`, re-queue for
 * processing, run afterCreate (element re-extraction), and emit
 * document.version_created. Returns the 202 Response (async re-processing,
 * mirrors the fresh-create path), or undefined when the row vanished between
 * the lookup and the update (caller falls through to the normal create path).
 */
async function reingestWithVersionBump(
  c: Context,
  workspaceId: string,
  repository: DocumentsRepository,
  documentId: string,
  existingStatus: string,
  input: CreateDocumentInput,
  queue: PgBoss | undefined,
  afterCreate: ((documentId: string) => Promise<void>) | undefined,
  emitVersionCreated: DocumentVersionCreatedEmitter | undefined,
  chunksRepository: ChunksRepository | undefined,
): Promise<Response | undefined> {
  // Guard (review CV-02): NEVER resurrect a document that is being deleted.
  // Centralised here so BOTH the pre-INSERT axis-3 path AND the external_id
  // 23505 race-recovery path fail-closed — updateWithVersionBump would reset
  // status → pending, reviving a row mid-deletion.
  if (existingStatus === 'deleting') {
    return c.json(
      { error: 'document_deleting', detail: `document ${documentId} is being deleted; re-ingest refused` },
      409,
    );
  }
  const bumped = await repository.updateWithVersionBump(workspaceId, documentId, input);
  if (bumped === undefined) return undefined;
  // BLOCKER fix (review M11-DOM-01): purge stale chunks BEFORE re-processing —
  // mirrors PUT /raw + PUT /url. Chunk delete cascades to embeddings (FK), so
  // the worker rebuilds both from the new content instead of leaving old-text
  // vectors (embedding upsert is ON CONFLICT DO NOTHING) or orphaned tail chunks.
  if (chunksRepository !== undefined) {
    await chunksRepository.deleteByDocumentId(workspaceId, bumped.id);
  }
  if (queue !== undefined) {
    await enqueueIngestJob(workspaceId, queue, repository, bumped);
  }
  if (afterCreate !== undefined) await afterCreate(bumped.id);
  if (emitVersionCreated !== undefined) {
    await emitVersionCreated({
      workspaceId,
      documentId: bumped.id,
      collection: input.collection_id,
      version: bumped.version,
    });
  }
  // Observability (review M11-WIRE-08): a structured line so ops can answer
  // "how many re-ingest version bumps happened" without a subscriber.
  reingestLog.info(
    {
      document_id: bumped.id,
      collection_id: input.collection_id,
      external_id: input.external_id ?? null,
      version: bumped.version,
      workspace_id: workspaceId,
    },
    'document.reingest.version_bumped',
  );
  c.header('X-Reingest', 'version-bumped');
  return c.json(bumped, 202);
}

async function createOrReturnCached(
  c: Context,
  workspaceId: string,
  repository: DocumentsRepository,
  input: CreateDocumentInput,
  queue: PgBoss | undefined,
  // r4-api-elements (D4): invoked ONLY on a fresh create (not cached) so element
  // extraction runs once per document at the boundary where content is in hand.
  afterCreate?: (documentId: string) => Promise<void>,
  // M11 ingest-robustness (ADR D3): emit document.version_created on a bump.
  emitVersionCreated?: DocumentVersionCreatedEmitter,
  // M11 (review M11-DOM-01): needed to purge stale chunks on a version bump.
  chunksRepository?: ChunksRepository,
): Promise<Response> {
  // EC-2 happy path: check for existing content-hash match BEFORE INSERT.
  // M11 (ADR D2 precedence axis 1): identical content is ALWAYS an idempotent
  // no-op — including a re-ingest of the same external_id with unchanged
  // content — so the version counter never bumps on a byte-identical re-send.
  //
  // KNOWN LIMITATION (review M11-DOM-02, accepted): content-dedup is
  // collection-scoped (the `documents_collection_sha256_unique` partial index
  // permits only ONE doc per (collection, content-hash)). So if a caller
  // re-ingests external_id=X with content byte-identical to a DIFFERENT doc
  // (external_id=Y) already in the collection, this axis returns doc Y as
  // cached and X is never created. Making external_id take precedence would
  // require reworking the collection-scoped content-uniqueness index — out of
  // M11 scope. Documented rather than papered over (Unbreakable Rule 3).
  const existing = await repository.checkContentHash(workspaceId, input.collection_id, input.sha256_hash);
  if (existing !== undefined) {
    c.header('X-Idempotent', 'cached');
    return c.json(existing, 200);
  }
  // F-dom-6 fix: parallel fast-path for idempotency_key axis. Without
  // this, an idempotency_key collision would bubble out of repository
  // .create as 23505 IDEMPOTENCY_IDX_NAME → 500. Uniform 200 cached is
  // the expected contract for BOTH dedupe axes.
  // M11 (ADR D2 precedence axis 2): a replayed request (same idempotency_key)
  // returns the prior result — it NEVER bumps the version.
  if (input.idempotency_key !== null && input.idempotency_key !== undefined) {
    const existingByKey = await repository.checkIdempotencyKey(
      workspaceId,
      input.collection_id,
      input.idempotency_key,
    );
    if (existingByKey !== undefined) {
      c.header('X-Idempotent', 'cached-via-idempotency-key');
      return c.json(existingByKey, 200);
    }
  }
  // M11 ingest-robustness (ADR D2 precedence axis 3): external_id is the
  // caller's stable DOCUMENT identity. A re-ingest whose content differs
  // (checkContentHash above already handled the identical case) updates the
  // document in place, increments `version`, re-queues it, and emits
  // document.version_created. This is the llama-index `_handle_upserts`
  // pattern (update-if-hash-differs), scoped to the caller's workspace.
  if (input.external_id !== null && input.external_id !== undefined) {
    const existingByExtId = await repository.checkExternalId(
      workspaceId,
      input.collection_id,
      input.external_id,
    );
    if (existingByExtId !== undefined) {
      const reingested = await reingestWithVersionBump(
        c, workspaceId, repository, existingByExtId.id, existingByExtId.status, input, queue, afterCreate, emitVersionCreated, chunksRepository,
      );
      if (reingested !== undefined) return reingested;
    }
  }

  try {
    const created = await repository.create(workspaceId, input);
    if (queue !== undefined) {
      await enqueueIngestJob(workspaceId, queue, repository, created);
    }
    if (afterCreate !== undefined) await afterCreate(created.id);
    return c.json(created, 202);
  } catch (err) {
    // EC-2 race recovery: 23505 on the load-bearing sha256 idx means
    // another concurrent request inserted between our checkContentHash
    // and our create. Re-query and return the winner.
    if (isUniqueViolation(err, SHA256_IDX_NAME)) {
      const winner = await repository.checkContentHash(workspaceId, input.collection_id, input.sha256_hash);
      if (winner !== undefined) {
        c.header('X-Idempotent', 'cached-via-race-recovery');
        return c.json(winner, 200);
      }
    }
    // F-dom-6 fix: race-recovery branch for the second dedupe axis. The
    // pre-INSERT fast-path closes the common case; this catches the
    // narrow window where two requests with the same idempotency_key
    // race past the SELECT and both attempt INSERT.
    if (
      isUniqueViolation(err, IDEMPOTENCY_IDX_NAME) &&
      input.idempotency_key !== null &&
      input.idempotency_key !== undefined
    ) {
      const winner = await repository.checkIdempotencyKey(
        workspaceId,
        input.collection_id,
        input.idempotency_key,
      );
      if (winner !== undefined) {
        c.header('X-Idempotent', 'cached-via-idempotency-key-race-recovery');
        return c.json(winner, 200);
      }
    }
    // M11 (ADR D2): race-recovery for the external_id axis. Two concurrent
    // first-time ingests of the same (collection_id, external_id) race past the
    // pre-INSERT checkExternalId and both attempt INSERT; the loser gets 23505
    // on documents_collection_external_id_unique. Re-query and re-ingest the
    // winner in place (its content may differ → version bump), or return it.
    if (
      isUniqueViolation(err, EXTERNAL_ID_IDX_NAME) &&
      input.external_id !== null &&
      input.external_id !== undefined
    ) {
      const winner = await repository.checkExternalId(
        workspaceId,
        input.collection_id,
        input.external_id,
      );
      if (winner !== undefined) {
        if (winner.sha256_hash === input.sha256_hash) {
          c.header('X-Idempotent', 'cached-via-external-id-race-recovery');
          return c.json(winner, 200);
        }
        const reingested = await reingestWithVersionBump(
          c, workspaceId, repository, winner.id, winner.status, input, queue, afterCreate, emitVersionCreated, chunksRepository,
        );
        if (reingested !== undefined) return reingested;
        return c.json(winner, 200);
      }
    }
    // FK violation: collection_id has no parent row → 404 collection_not_found
    if (isForeignKeyViolation(err, COLLECTION_FK_NAME)) {
      return c.json(
        { error: 'collection_not_found', id: input.collection_id },
        404,
      );
    }
    throw err;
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

    const content = deps.fetcher
      ? await deps.fetcher(safeUrl.toString())
      : await fetchPinned(pinned, MAX_FETCH_BYTES, deps.dnsResolver);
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

    const content = deps.fetcher
      ? await deps.fetcher(safeUrl.toString())
      : await fetchPinned(pinned, MAX_FETCH_BYTES, deps.dnsResolver);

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
