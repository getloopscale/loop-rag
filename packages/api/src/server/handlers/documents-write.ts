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
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { VideoModeSchema } from 'looprag-contract/document';
import { parseOkfFrontmatter } from 'looprag-core/pipeline';

import { FileParseError, fileToChunks, fileToText, isHiResMime, isSupportedMime, mimeToContentType, SUPPORTED_MIMES, videoLoaderMapFor } from '../ingest/file-to-text.js';
import { detectPdfOcrGap } from '../ingest/ocr-gap.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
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
  parseIfMatch,
  readJsonBody,
  reingestMetadata,
  tryCancelActiveJob,
  versionEtag,
  versionMismatch,
} from './_internal/helpers.js';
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
  // never fails the ingest. Remediation: the docling-OCR opt-in (LOOPRAG_DOCLING_URL +
  // ingest_mode=hi_res).
  if (await detectPdfOcrGap({ mime, buf, text: content })) {
    metadata['ocr_gap'] = true;
    // eslint-disable-next-line no-console -- structured stderr signal; the gap must not be silent
    console.error(
      `[ingest] ocr_gap detected (${file.name}): image-only PDF — body not extracted; enable docling-OCR (LOOPRAG_DOCLING_URL + ingest_mode=hi_res) to OCR it`,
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

/** r4-api-documents-file-upload T1.2: POST /v1/documents (multipart). */
export function registerMultipartUploadRoute(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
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

    // EC-2: delete old chunks before re-ingest
    if (deps.chunksRepository !== undefined) await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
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
    if (deps.queue === undefined) return queueUnavailable(c);
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined || doc.source_type !== 'wiki') {
      return c.json({ error: 'wiki_page_not_found' }, 404);
    }
    if (doc.status === 'deleting') return documentDeleting(c, id);

    // An edit says which version it started from. Without the header the last write wins, which
    // is what clients older than this check expect.
    const ifMatch = parseIfMatch(c.req.header('if-match'));
    if (ifMatch === 'invalid') {
      return c.json(
        { error: 'invalid_if_match', detail: 'If-Match must be the ETag of the page, for example "3", or *' },
        400,
      );
    }
    if (typeof ifMatch === 'number' && ifMatch !== doc.version) return versionMismatch(c, id, doc.version);

    const body = await readJsonBody<{ name?: string; content?: string }>(c);
    if (typeof body.content !== 'string' || body.content.trim().length === 0) {
      return c.json({ error: 'invalid_content', detail: 'content must be a non-empty string' }, 422);
    }
    if (Buffer.byteLength(body.content, 'utf8') > MAX_RAW_CONTENT_BYTES) {
      return c.json({ error: 'content_too_large', detail: `content exceeds ${MAX_RAW_CONTENT_BYTES} bytes` }, 413);
    }

    // OKF-aware: parse frontmatter, embed the STRIPPED body, surface okf as metadata.
    const { okf, content: strippedContent } = parseOkfFrontmatter(body.content);
    const nextName =
      typeof body.name === 'string' && body.name.trim() !== '' ? body.name : doc.name;

    const outcome = await deps.repository.updateIfUnchanged(
      getPrincipal(c).workspaceId,
      id,
      {
        status: 'pending',
        bump_version: true,
        name: nextName,
        metadata: reingestMetadata(doc.metadata, {
          raw_content: strippedContent,
          content_type: 'text',
          okf,
        }),
      },
      { status: doc.status, jobId: observedJobId(doc.metadata), version: doc.version },
    );
    if (outcome.outcome === 'not_found') return notFound(c, id);
    if (outcome.outcome === 'conflict') {
      const current = await deps.repository.get(getPrincipal(c).workspaceId, id);
      if (current === undefined) return notFound(c, id);
      return typeof ifMatch === 'number' && current.version !== ifMatch
        ? versionMismatch(c, id, current.version)
        : documentConflict(c, id);
    }

    await tryCancelActiveJob(doc.status, doc.metadata, deps.queue);
    if (deps.chunksRepository !== undefined) {
      await deps.chunksRepository.deleteByDocumentId(getPrincipal(c).workspaceId, id);
    }
    await enqueueFreshIngestJob(c, deps.repository, deps.queue, id);
    await reextractElements(
      deps,
      getPrincipal(c).workspaceId,
      id,
      doc.collection_id,
      strippedContent,
      'text',
    );
    const updated = await deps.repository.get(getPrincipal(c).workspaceId, id);
    c.header('ETag', versionEtag(outcome.document.version));
    return c.json(updated, 202);
  });
}
