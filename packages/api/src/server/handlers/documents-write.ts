/**
 * `/v1/documents` file-write surfaces (issue #83 — extracted from `documents.ts`
 * to keep every handler file within the 500-LoC budget). Behavior-preserving:
 * `parseMultipartUpload` + the multipart `POST /v1/documents` and the
 * `PUT /v1/documents/:id/{raw,url}` re-ingest handlers moved verbatim.
 *
 *  - POST /v1/documents            — multipart file upload (T1.2)
 *  - PUT  /v1/documents/:id/raw    — content-replace re-ingest (T2.1)
 *  - PUT  /v1/documents/:id/url    — url-replace re-ingest (T2.2)
 */
import { createHash } from 'node:crypto';

import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { VideoModeSchema } from 'looprag-contract/document';
import { parseOkfFrontmatter } from 'looprag-core/pipeline';

import { extractAtUpload, extractFile, type UploadedText } from '../ingest/extract-file.js';
import { FileParseError, isSupportedMime, mimeToContentType, SUPPORTED_MIMES, videoLoaderMapFor } from '../ingest/file-to-text.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { UploadedFile } from '../originals/originals.js';
import { WAITING_FILE } from '../queue/ingest-jobs.js';
import { sha256 } from '../shared/sha256-hash.js';
import type { CreateDocumentInput } from '../store/documents-store.js';
import {
  assertPublicUrlPinned,
  UrlSafetyError,
  type PinnedUrl,
} from '../webhooks/url-safety.js';

import {
  MAX_RAW_CONTENT_BYTES,
  documentConflict,
  documentDeleting,
  enqueueFreshIngestJob,
  observedJobId,
  readJsonBody,
  reingestMetadata,
  tryCancelActiveJob,
} from './_internal/helpers.js';
import { keepOriginal } from './_internal/keep-original.js';
import { findEditablePage, saveWikiPage } from './_internal/save-wiki-page.js';
import {
  MAX_FETCH_BYTES,
  createOrReturnCached,
  elementAfterCreate,
  notFound,
  queueUnavailable,
  reextractElements,
  rejectBinaryUrlContent,
  resolveIngestMode,
  type DocumentsRoutesDeps,
} from './documents-ingest-shared.js';
import { emptyUrlResponse, fetchDocumentContent, UrlFetchError, urlFetchErrorResponse } from './documents-url-fetch.js';

/** Parse and validate multipart file upload body (CC extraction from POST /documents). */
export async function parseMultipartUpload(
  c: Context,
  body: Record<string, unknown>,
  canWait: boolean,
): Promise<Response | { collectionId: string; name: string; content: string; hash: string; metadata: Record<string, unknown>; externalId: string | null; contentType: string; waits: boolean; file: UploadedFile }> {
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
  let extracted: UploadedText;
  try {
    const uploaded = {
      bytes: buf, mime, name: file.name, mode: ingestMode,
      ...(videoLoaderOverride === undefined ? {} : { videoLoaders: videoLoaderOverride }),
    };
    extracted = canWait ? await extractAtUpload(uploaded) : { ...(await extractFile(uploaded)), waits: false };
  } catch (err) {
    if (err instanceof FileParseError) return c.json({ error: 'file_parse_error', detail: err.message }, 422);
    throw err;
  }
  const { content, waits } = extracted;
  if (!waits && content.trim().length === 0) {
    return c.json({ error: 'empty_content', detail: 'file produced no text content' }, 422);
  }
  // The text of a file that waits is not known yet, so the same file in the same mode is a repeat.
  const hash = waits ? sha256(`${ingestMode}:${createHash('sha256').update(buf).digest('hex')}`) : sha256(content);
  const name = typeof body['name'] === 'string' && body['name'] !== '' ? body['name'] : file.name;
  let metadata: Record<string, unknown> = {};
  if (typeof body['metadata'] === 'string' && body['metadata'] !== '') {
    try {
      metadata = JSON.parse(body['metadata']) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'invalid_metadata', detail: 'metadata field is not valid JSON' }, 422);
    }
  }
  // SECURITY (M4 review M4-DOM-01): these belong to the server. A caller that could send its own
  // `loaded_chunks` would choose what the worker indexes.
  for (const key of ['loaded_chunks', 'ingest_mode', 'ocr_gap', 'page_starts', WAITING_FILE]) delete metadata[key];
  const { content_type: contentType, ...serverMetadata } = extracted.metadata;
  Object.assign(metadata, serverMetadata, waits ? { [WAITING_FILE]: true } : {});
  // M11 (review M11-WIRE-07): thread external_id from the multipart form so a
  // re-uploaded file under the same stable external_id version-bumps in place,
  // consistent with the raw + url JSON paths.
  const externalId = typeof body['external_id'] === 'string' && body['external_id'] !== '' ? body['external_id'] : null;
  return { collectionId, name, content, hash, metadata, externalId, contentType, waits, file: { bytes: buf, mime, name: file.name } };
}

/** r4-api-documents-file-upload T1.2: POST /v1/documents (multipart). */
export function registerMultipartUploadRoute(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
  app.post('/v1/documents', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await c.req.parseBody();

    const parsed = await parseMultipartUpload(c, body, deps.waitingFiles !== undefined);
    if (parsed instanceof Response) return parsed;

    const workspaceId = getPrincipal(c).workspaceId;
    const store = parsed.waits ? deps.waitingFiles?.originals : deps.originals;
    const originalId = await keepOriginal(c, store, workspaceId, parsed.file);
    if (originalId instanceof Response) return originalId;

    const input: CreateDocumentInput = {
      collection_id: parsed.collectionId,
      name: parsed.name,
      ...(originalId === undefined ? {} : { original_id: originalId }),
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
      deps.originals,
    );
  });
}

/** r4-api-documents-file-upload T2.1/T2.2: PUT /v1/documents/:id/{raw,url} content-replace re-ingest. */
export function registerReingestRoutes(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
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
      { status: 'pending', bump_version: true, metadata: reingestMetadata(doc.metadata, { raw_content: body.content, content_type: 'text' }) },
      { status: doc.status, jobId: observedJobId(doc.metadata), version: doc.version },
    );
    if (outcome.outcome === 'not_found') return notFound(c, id);
    if (outcome.outcome === 'conflict') return documentConflict(c, id);

    // EC-3: best-effort cancel the (now-confirmed-current) active job. #74
    // (CONC-02): a cancel failure never strands the doc — we always enqueue
    // below and the stale job fences itself out (worker #74).
    await tryCancelActiveJob(doc.status, doc.metadata, deps.queue);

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
    // #104: url re-ingest is text-only — reject a binary document (PDF) before the CAS
    // instead of silently re-ingesting garbage. Typed 422 → multipart path (ocr_gap).
    const binaryReject = rejectBinaryUrlContent(c, content) ?? emptyUrlResponse(c, content);
    if (binaryReject !== undefined) return binaryReject;

    // Issue #71 + #70: the CAS runs ONLY after the fetch succeeds — a failed
    // fetch (502 above) returns before any mutation, and only the CAS winner
    // proceeds to cancel/delete/enqueue. A concurrent re-ingest loser gets 409
    // (fetch-first, CAS-second, cancel-after-CAS — preserves #68 + #70).
    const outcome = await deps.repository.updateIfUnchanged(
      getPrincipal(c).workspaceId,
      id,
      // ROADMAP-v2 M0 — url re-ingest is text; reset modality to `text` (override any stale value).
      { status: 'pending', bump_version: true, source_uri: safeUrl.toString(), metadata: reingestMetadata(doc.metadata, { raw_content: content, content_type: 'text' }) },
      { status: doc.status, jobId: observedJobId(doc.metadata), version: doc.version },
    );
    if (outcome.outcome === 'not_found') return notFound(c, id);
    if (outcome.outcome === 'conflict') return documentConflict(c, id);

    // EC-3 + issue #70: best-effort cancel the (now-confirmed-current) active
    // job (see PUT /raw — #74 CONC-02: a cancel failure never strands the doc).
    await tryCancelActiveJob(doc.status, doc.metadata, deps.queue);

    // Issue #74: always enqueue one fresh job (see PUT /raw for the rationale).
    await enqueueFreshIngestJob(c, deps.repository, deps.queue, id);
    // T4.2: re-extract elements over the freshly-fetched content.
    await reextractElements(deps, getPrincipal(c).workspaceId, id, doc.collection_id, content, 'text');
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return c.json(updated, 202);
  });

  // KB0 — Wiki page lifecycle: update an existing wiki page in place (rag:write).
  // OKF-aware sibling of PUT /v1/documents/:id/raw — re-parses the frontmatter
  // (type/tags/description/path), embeds the frontmatter-STRIPPED body, maps okf ->
  // doc metadata, and re-embeds via the same concurrency-safe re-ingest path.
  // Rename/move is a content update (the OKF `path` lives in the frontmatter).
  app.put('/v1/wiki/pages/:id', requireScopeOnPrincipal('rag:write'), async (c) => {
    const editable = await findEditablePage(c, deps, c.req.param('id'));
    if (editable instanceof Response) return editable;

    const body = await readJsonBody<{ name?: string; content?: string }>(c);
    if (typeof body.content !== 'string' || body.content.trim().length === 0) {
      return c.json({ error: 'invalid_content', detail: 'content must be a non-empty string' }, 422);
    }
    if (Buffer.byteLength(body.content, 'utf8') > MAX_RAW_CONTENT_BYTES) {
      return c.json({ error: 'content_too_large', detail: `content exceeds ${MAX_RAW_CONTENT_BYTES} bytes` }, 413);
    }

    // OKF-aware: parse frontmatter, embed the STRIPPED body, surface okf as metadata.
    const { okf, content: strippedContent } = parseOkfFrontmatter(body.content);
    const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name : editable.page.name;
    return saveWikiPage(c, deps, editable, { name, content: strippedContent, okf });
  });
}
