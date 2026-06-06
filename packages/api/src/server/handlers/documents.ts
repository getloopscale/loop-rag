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
 *
 * DEFERRED:
 *  - POST /v1/documents/:id/retry — requires full T3.3 checkpoint
 *    integration; backlog slice `r4-api-documents-retry-endpoint`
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

import { isCancellable } from '../lib/ingest-state-machine.js';
import { isForeignKeyViolation, isUniqueViolation } from '../lib/pg-errors.js';
import { INGEST_SEND_OPTIONS, JOB_NAMES } from '../lib/queue.js';
import { sha256 } from '../lib/sha256-hash.js';
import {
  assertPublicUrl,
  UrlSafetyError,
  type DnsResolver,
} from '../lib/url-safety.js';
import type {
  CreateDocumentInput,
  DocumentsRepository,
  UpdateDocumentInput,
} from '../store/documents-store.js';

const SHA256_IDX_NAME = 'documents_collection_sha256_unique';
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
const MAX_RAW_CONTENT_BYTES = Number(
  process.env['DOCUMENTS_MAX_RAW_CONTENT_BYTES'] ?? 10_485_760,
);
const MAX_FETCH_BYTES = Number(
  process.env['DOCUMENTS_MAX_FETCH_BYTES'] ?? 26_214_400,
); // 25 MB default for fetched URLs

export interface PostRawBody {
  readonly collection_id: string;
  readonly name: string;
  readonly content: string;
  readonly mode?: IngestMode;
  readonly idempotency_key?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface PostUrlBody {
  readonly collection_id: string;
  readonly name: string;
  readonly url: string;
  readonly mode?: IngestMode;
  readonly idempotency_key?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface DocumentsRoutesDeps {
  readonly repository: DocumentsRepository;
  /** Optional pg-boss queue. When absent, POST endpoints return 503. */
  readonly queue?: PgBoss;
  /** Test seam — production uses native fetch. */
  readonly fetcher?: (url: string) => Promise<string>;
  /** Test seam — passed through to assertPublicUrl. */
  readonly dnsResolver?: DnsResolver;
}

async function readJsonBody<T extends object>(c: Context): Promise<T> {
  try {
    const parsed = (await c.req.json()) as unknown;
    if (parsed !== null && typeof parsed === 'object') {
      return parsed as T;
    }
  } catch {
    // lax: missing body / non-JSON content-type
  }
  return {} as T;
}

function notFound(c: Context, id: string): Response {
  return c.json({ error: 'document_not_found', id }, 404);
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

async function enqueueIngestJob(queue: PgBoss, docId: string): Promise<void> {
  await queue.send(JOB_NAMES.INGEST_DOCUMENT, { doc_id: docId }, INGEST_SEND_OPTIONS);
}

async function createOrReturnCached(
  c: Context,
  repository: DocumentsRepository,
  input: CreateDocumentInput,
  queue: PgBoss | undefined,
): Promise<Response> {
  // EC-2 happy path: check for existing content-hash match BEFORE INSERT
  const existing = await repository.checkContentHash(input.collection_id, input.sha256_hash);
  if (existing !== undefined) {
    c.header('X-Idempotent', 'cached');
    return c.json(existing, 200);
  }

  try {
    const created = await repository.create(input);
    if (queue !== undefined) {
      await enqueueIngestJob(queue, created.id);
    }
    return c.json(created, 202);
  } catch (err) {
    // EC-2 race recovery: 23505 on the load-bearing sha256 idx means
    // another concurrent request inserted between our checkContentHash
    // and our create. Re-query and return the winner.
    if (isUniqueViolation(err, SHA256_IDX_NAME)) {
      const winner = await repository.checkContentHash(input.collection_id, input.sha256_hash);
      if (winner !== undefined) {
        c.header('X-Idempotent', 'cached-via-race-recovery');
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

export function registerDocumentsRoutes(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
  app.post('/v1/documents/raw', async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<PostRawBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.content !== 'string') {
      return c.json({ error: 'invalid_content', detail: 'content must be a string' }, 422);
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
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'raw',
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      ...(body.metadata === undefined ? {} : { metadata: body.metadata }),
    };
    return createOrReturnCached(c, deps.repository, input, deps.queue);
  });

  app.post('/v1/documents/url', async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<PostUrlBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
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

    // EC-1: SSRF guard BEFORE fetch
    let safeUrl: URL;
    try {
      safeUrl = await assertPublicUrl(body.url, deps.dnsResolver);
    } catch (err) {
      if (err instanceof UrlSafetyError) {
        return c.json({ error: 'url_unsafe', reason: err.reason, url: body.url }, 422);
      }
      throw err;
    }
    // F-dom-10 fix: strip URL userinfo before persisting source_uri
    safeUrl.username = '';
    safeUrl.password = '';

    const fetcher =
      deps.fetcher ??
      (async (url: string): Promise<string> => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
        // F-dom-4 fix: enforce fetch body size cap
        const contentLength = res.headers.get('content-length');
        if (contentLength !== null && Number(contentLength) > MAX_FETCH_BYTES) {
          throw new Error(`fetch body exceeds ${MAX_FETCH_BYTES} bytes`);
        }
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_FETCH_BYTES) {
          throw new Error(`fetched content exceeds ${MAX_FETCH_BYTES} bytes`);
        }
        return text;
      });
    const content = await fetcher(safeUrl.toString());
    const hash = sha256(content);
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'url',
      source_uri: safeUrl.toString(),
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      ...(body.metadata === undefined ? {} : { metadata: body.metadata }),
    };
    return createOrReturnCached(c, deps.repository, input, deps.queue);
  });

  app.get('/v1/documents', async (c) => {
    const collectionId = c.req.query('collection_id');
    const items = await deps.repository.list(
      collectionId === undefined ? undefined : { collection_id: collectionId },
    );
    return c.json({ items }, 200);
  });

  app.get('/v1/documents/:id', async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(id);
    if (doc === undefined) return notFound(c, id);
    return c.json(doc, 200);
  });

  app.patch('/v1/documents/:id', async (c) => {
    const id = c.req.param('id');
    const body = await readJsonBody<UpdateDocumentInput>(c);
    const updated = await deps.repository.update(id, body);
    if (updated === undefined) return notFound(c, id);
    return c.json(updated, 200);
  });

  app.delete('/v1/documents/:id', async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(id);
    if (doc === undefined) return notFound(c, id);

    // EC-3 + F-db-2 fix: atomic transition + delete via deleteAtomic.
    // SELECT FOR UPDATE in the repo serialises concurrent DELETEs and
    // closes the 2-round-trip race between update(status='deleting')
    // and delete(). Cascade FKs from T1.2 schema clean up checkpoints.
    // boss.cancel(jobId) optimization still deferred — worker self-aborts
    // via state machine.
    const ok = await deps.repository.deleteAtomic(id, isCancellable(doc.status));
    if (!ok) return notFound(c, id);
    return c.body(null, 204);
  });
}
