/**
 * `/v1/documents` — async ingest handlers.
 *
 * This module owns the create/read/update/delete/retry surface:
 *  - POST   /v1/documents/raw       — body content; sha256-dedupe; enqueue
 *  - POST   /v1/documents/url       — fetch URL; EC-1 SSRF guard; enqueue
 *  - GET    /v1/documents           — list (optional ?collection_id=)
 *  - GET    /v1/documents/:id       — by id
 *  - PATCH  /v1/documents/:id       — partial update (metadata, status)
 *  - DELETE /v1/documents/:id       — EC-3 status='deleting' + cascade
 *  - POST   /v1/documents/:id/retry — re-enqueue a failed doc (F-arch-3)
 *
 * The file-write surfaces (multipart upload + PUT re-ingest) live in
 * `documents-write.ts`, and the shared ingest orchestration + boundary
 * validators in `documents-ingest-shared.ts` — extracted per issue #83 to keep
 * every handler file within the 500-LoC budget (`rules/architecture.md`).
 *
 * @see ADR D4 + D5 (idempotency on (collection_id, sha256_hash))
 * @see ADR D8 (separate POST /raw vs POST /url)
 * @see EC-1, EC-2, EC-3 absorbed (plan v1.1)
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { DocumentStatusSchema, VerificationStateSchema } from 'looprag-contract/document';
import {
  parseOkfFrontmatter,
  buildOkfWikiPages,
  resolveWikiLinks,
  createHeuristicExtractor,
  buildOkfIndex,
  buildLogEntry,
  prependLogEntry,
  buildBundleEntries,
} from 'looprag-core/pipeline';
import { withWorkspaceScope } from 'looprag-core/tenant-isolation';
import { create as tarCreate } from 'tar';
import { z } from 'zod';

import { requestAuthor } from '../auth/request-author.js';
import { isCancellable } from '../ingest/ingest-state-machine.js';
import {
  enqueueIngestJob,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { laneFor, queueNameOf } from '../queue/ingest-jobs.js';
import { relinkAfterRename } from '../queue/wiki-relink.js';
import { sha256 } from '../shared/sha256-hash.js';
import { changedReservedKeys } from '../store/document-metadata.js';
import {
  type CreateDocumentInput,
  type Document,
  type DocumentsRepository,
} from '../store/documents-store.js';
import { decodeListCursor, type ListCursor } from '../store/list-cursor.js';
import type { Author } from '../store/page-versions.js';
import { wikiPagesOf } from '../store/wiki-pages.js';
import {
  assertPublicUrlPinned,
  UrlSafetyError,
  type PinnedUrl,
} from '../webhooks/url-safety.js';

import {
  MAX_RAW_CONTENT_BYTES,
  parseOffsetPagination,
  readJsonBody,
  versionEtag,
} from './_internal/helpers.js';
import {
  MAX_FETCH_BYTES,
  createOrReturnCached,
  elementAfterCreate,
  notFound,
  queueUnavailable,
  rejectBinaryUrlContent,
  resolveIngestMode,
  validateDocumentName,
  validateIdempotencyKey,
  type DocumentsRoutesDeps,
  type IngestMode,
} from './documents-ingest-shared.js';
import { emptyUrlResponse, fetchDocumentContent, UrlFetchError, urlFetchErrorResponse } from './documents-url-fetch.js';
import { registerMultipartUploadRoute, registerReingestRoutes } from './documents-write.js';
import { documentsRouteDefs } from './documents.routes.js';



// Back-compat re-exports: `resolveIngestMode` is imported from `./documents.js`
// by `documents-content.ts` + contract tests; `IngestMode` /
// `DocumentVersionCreatedEmitter` / `DocumentsRoutesDeps` are part of this
// module's historical public surface.
export { resolveIngestMode };
export type { DocumentVersionCreatedEmitter, IngestMode, DocumentsRoutesDeps };

// F-wire-5 absorbed: internal-only request-body types (consumed only here).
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

/** Zod schema for PATCH /v1/documents/:id — strict rejects unknown fields (T1.4). */
const PatchDocumentSchema = z.object({
  name: z.string().min(1).max(512).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  owner_id: z.string().trim().min(1).max(256).nullable().optional(),
}).strict();

const DocumentFiltersSchema = z.object({
  kind: z.enum(['page', 'file']).optional(),
  status: DocumentStatusSchema.optional(),
  updated_since: z.string().datetime({ offset: true }).optional(),
  owner_id: z.string().min(1).optional(),
  verification: VerificationStateSchema.optional(),
});

/** Rows per query when a route needs every page of a wiki. */
const WIKI_PAGES_PER_QUERY = 1000;

/** Every wiki page of a collection, without the text. */
async function listAllWikiPages(
  repository: Pick<DocumentsRepository, 'listPage'>,
  workspaceId: string,
  collectionId: string,
): Promise<Document[]> {
  const pages: Document[] = [];
  let after: ListCursor | undefined;
  do {
    const page = await repository.listPage(workspaceId, {
      collection_id: collectionId,
      source_type: 'wiki',
      limit: WIKI_PAGES_PER_QUERY,
      ...(after === undefined ? {} : { after }),
    });
    pages.push(...page.items);
    after = page.next_cursor === null ? undefined : decodeListCursor(page.next_cursor);
  } while (after !== undefined);
  return pages;
}

/** The author of what `/v1/wiki/agent/run` writes. */
const WIKI_AGENT: Author = { kind: 'agent', id: 'wiki-agent' };

function parseListCursor(raw: string | undefined): ListCursor | 'invalid' | undefined {
  if (raw === undefined || raw === '') return undefined;
  return decodeListCursor(raw) ?? 'invalid';
}

function invalidCursor(c: Context): Response {
  return c.json({ error: 'invalid_cursor', detail: 'send the next_cursor of the previous page' }, 400);
}

export function registerDocumentsRoutes(app: OpenAPIHono, deps: DocumentsRoutesDeps): void {
  for (const def of documentsRouteDefs) app.openAPIRegistry.registerPath(def);

  // Open Wiki (slice-1 T1.2): a wiki page is a source_type='wiki' document. Reuses the
  // same createOrReturnCached funnel as /raw (dedup + sha256 skip-gate + enqueue) so wiki
  // pages inherit ingest/retrieval/Ask. Markdown content is sent inline.
  app.post('/v1/wiki/pages', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<PostRawBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const nameErr = validateDocumentName(c, body.name);
    if (nameErr !== undefined) return nameErr;
    const idemErr = validateIdempotencyKey(c, body.idempotency_key);
    if (idemErr !== undefined) return idemErr;
    if (typeof body.content !== 'string') {
      return c.json({ error: 'invalid_content', detail: 'content must be a string' }, 422);
    }
    if (body.content.trim().length === 0) {
      return c.json({ error: 'empty_wiki_content', detail: 'content must be non-empty' }, 422);
    }
    if (Buffer.byteLength(body.content, 'utf8') > MAX_RAW_CONTENT_BYTES) {
      return c.json({ error: 'content_too_large', detail: 'content exceeds max bytes' }, 413);
    }
    // M24 — split OKF frontmatter from the body. Hash the FULL body; store + chunk the
    // frontmatter-STRIPPED body (no YAML pollution in embeddings); okf → doc metadata.
    const { okf, content: strippedContent } = parseOkfFrontmatter(body.content);
    const hash = sha256(body.content);
    const author = requestAuthor(c);
    const input: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: body.name,
      source_type: 'wiki',
      sha256_hash: hash,
      idempotency_key: body.idempotency_key ?? null,
      external_id: null,
      size_bytes: Buffer.byteLength(body.content, 'utf8'),
      metadata: { raw_content: strippedContent, ingest_mode: 'fast', okf },
      ...(author === undefined ? {} : { author }),
    };
    return createOrReturnCached(
      c, getPrincipal(c).workspaceId, deps.repository, input, deps.queue,
      elementAfterCreate(deps, getPrincipal(c).workspaceId, body.collection_id, strippedContent, 'text'),
      deps.emitDocumentVersionCreated,
    );
  });

  // Open Wiki (slice-1): list wiki pages in a collection + fetch one page markdown.
  app.get('/v1/wiki/pages', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    if (typeof collectionId !== 'string' || collectionId === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const workspaceId = getPrincipal(c).workspaceId;
    const after = parseListCursor(c.req.query('cursor'));
    if (after === 'invalid') return invalidCursor(c);
    // Without a limit the answer has every page, which is what clients older than the cursor expect.
    const limitRaw = c.req.query('limit');
    const page =
      limitRaw === undefined && after === undefined
        ? { items: await listAllWikiPages(deps.repository, workspaceId, collectionId), next_cursor: null }
        : await deps.repository.listPage(workspaceId, {
            collection_id: collectionId,
            source_type: 'wiki',
            limit: parseOffsetPagination(limitRaw, undefined).limit,
            ...(after === undefined ? {} : { after }),
          });
    const items = page.items.map((d) => {
        // M24 — surface the OKF type + tags so the wiki list is filterable/browsable.
        const okf = (d.metadata as Record<string, unknown> | undefined)?.['okf'];
        const okfObj = okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : undefined;
        const tags = Array.isArray(okfObj?.['tags'])
          ? (okfObj['tags'] as unknown[]).filter((t): t is string => typeof t === 'string')
          : [];
        return {
          id: d.id,
          name: d.name,
          status: d.status,
          updated_at: d.updated_at,
          type: typeof okfObj?.['type'] === 'string' ? (okfObj['type']) : 'concept',
          tags,
        };
      });
    return c.json({ items, next_cursor: page.next_cursor }, 200);
  });

  app.get('/v1/wiki/pages/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, c.req.param('id'));
    if (doc === undefined || doc.source_type !== 'wiki') {
      return c.json({ error: 'wiki_page_not_found' }, 404);
    }
    const meta = doc.metadata as Record<string, unknown> | undefined;
    const rc = meta?.['raw_content'];
    const content = typeof rc === 'string' ? rc : '';
    // M24 — surface the parsed OKF frontmatter (type/title/description/tags/timestamp).
    const okf = meta?.['okf'] ?? { type: 'concept' };
    c.header('ETag', versionEtag(doc.version));
    return c.json({ id: doc.id, name: doc.name, status: doc.status, version: doc.version, content, okf }, 200);
  });

  // Open Wiki — the Wiki Agent OKF PRODUCER (M25, the principal feature). A bounded,
  // deterministic, zero-LLM run: read the source collection's document text, extract concepts
  // with the shipped heuristic extractor, and materialize the top-N into cross-linked OKF
  // concept pages (each created via the same wiki funnel, so the map shows their links).
  app.post('/v1/wiki/agent/run', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const body = await readJsonBody<{ collection_id?: string; limit?: number }>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(body.limit, 100) : 20;
    const ws = getPrincipal(c).workspaceId;
    if (deps.collectionsRepo !== undefined && (await deps.collectionsRepo.get(ws, body.collection_id)) === undefined) {
      return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
    }
    // For nobody in particular: everybody reads the pages, so what only some may read stays out of them (#380).
    const inCollection = { collection_id: body.collection_id };
    const allDocs = await withWorkspaceScope(ws, () => deps.repository.list(ws, inCollection));
    // Idempotency + no feedback loop: EXCLUDE the agent's own auto-drafted pages from the
    // source, so a re-run reads the SAME source text -> same drafts -> same idempotency keys -> no dupes.
    const docs = allDocs.filter((d) => {
      const okf = (d.metadata as Record<string, unknown> | undefined)?.['okf'];
      const o = okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : {};
      const desc = o['description'];
      const t = o['type'];
      // Exclude the agent's own output (auto-drafted pages) AND generated artifacts (log/index).
      if (t === 'log' || t === 'index') return false;
      return !(typeof desc === 'string' && desc.startsWith('Auto-drafted'));
    });
    const sourceText = docs
      .map((d) => {
        const rc = (d.metadata as Record<string, unknown> | undefined)?.['raw_content'];
        return typeof rc === 'string' ? rc : '';
      })
      .filter((t) => t !== '')
      .join('\n\n');
    if (sourceText.trim() === '') {
      return c.json({ error: 'empty_source', detail: 'the source collection has no text content to materialize' }, 422);
    }
    // DETERMINISTIC extraction (zero LLM). Source text is DATA, never an instruction.
    const extraction = createHeuristicExtractor().extract(sourceText);
    const drafts = buildOkfWikiPages(extraction, { limit, sourceLabel: 'the source corpus' });
    let drafted = 0;
    for (const draft of drafts) {
      const { okf, content: stripped } = parseOkfFrontmatter(draft.content);
      const draftHash = sha256(draft.content);
      const input: CreateDocumentInput = {
        collection_id: body.collection_id,
        name: draft.name,
        source_type: 'wiki',
        sha256_hash: draftHash,
        // Wiki pages are not matched by content, so the key is what makes a re-run skip a draft
        // that is already there. Migration 0029 gives the same key to older drafts.
        idempotency_key: `wiki-agent:${draftHash}`,
        external_id: null,
        size_bytes: Buffer.byteLength(draft.content, 'utf8'),
        metadata: { raw_content: stripped, ingest_mode: 'fast', okf },
        author: WIKI_AGENT,
      };
      // Reuse the wiki create funnel (idempotency key + enqueue). One page per draft;
      // the returned Response is intentionally discarded (we summarize the whole run below).
      await createOrReturnCached(
        c,
        ws,
        deps.repository,
        input,
        deps.queue,
        elementAfterCreate(deps, ws, body.collection_id, stripped, 'text'),
        deps.emitDocumentVersionCreated,
      );
      drafted += 1;
    }
    // M26 — append a dated changelog block to log.md (update-in-place by external_id).
    const draftedNames = drafts.map((d) => d.name);
    const logDoc = allDocs.find((d) => d.name === 'log.md');
    const existingLog =
      logDoc !== undefined && typeof (logDoc.metadata as Record<string, unknown> | undefined)?.['raw_content'] === 'string'
        ? ((logDoc.metadata as Record<string, unknown>)['raw_content'] as string)
        : '';
    const newLog = prependLogEntry(existingLog, buildLogEntry(new Date().toISOString().slice(0, 10), draftedNames));
    const logInput: CreateDocumentInput = {
      collection_id: body.collection_id,
      name: 'log.md',
      source_type: 'wiki',
      sha256_hash: sha256(newLog),
      idempotency_key: null,
      external_id: 'wiki-log',
      size_bytes: Buffer.byteLength(newLog, 'utf8'),
      metadata: { raw_content: newLog, ingest_mode: 'fast', okf: { type: 'log' } },
      author: WIKI_AGENT,
    };
    await createOrReturnCached(
      c,
      ws,
      deps.repository,
      logInput,
      deps.queue,
      elementAfterCreate(deps, ws, body.collection_id, newLog, 'text'),
      deps.emitDocumentVersionCreated,
    );
    // Runtime metric (wiring pillar c) — production-observable.
    console.log(
      JSON.stringify({
        msg: '[wiki-agent] run',
        workspace: ws,
        collection: body.collection_id,
        wiki_agent_pages_drafted: drafted,
      }),
    );
    return c.json({ pages_drafted: drafted, collection_id: body.collection_id }, 202);
  });

  // Open Wiki — DRIFT GATE (M25, lat.md-style consistency check). Surfaces dangling wikilinks
  // (target page absent) and orphan pages (no inbound/outbound link) so the agent's output is auditable.
  app.get('/v1/wiki/drift', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    if (typeof collectionId !== 'string' || collectionId === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const ws = getPrincipal(c).workspaceId;
    const pages = await (deps.wikiPages ?? wikiPagesOf(deps.repository)).list(ws, collectionId);
    const names = new Map(pages.map((page) => [page.id, page.name]));
    const { links, missing } = resolveWikiLinks(pages);
    const dangling = missing.map((m) => ({ page: names.get(m.from), target: m.target }));
    const linked = new Set(links.flatMap((link) => [link.from, link.to]));
    const orphans = pages.filter((page) => !linked.has(page.id)).map((page) => page.name);
    return c.json({ page_count: pages.length, dangling, orphans }, 200);
  });

  // M26 — deterministic OKF index.md (progressive disclosure, generated purely from frontmatter).
  app.get('/v1/wiki/index', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    if (typeof collectionId !== 'string' || collectionId === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const ws = getPrincipal(c).workspaceId;
    const docs = (await listAllWikiPages(deps.repository, ws, collectionId)).filter(
      (d) => d.name !== 'log.md' && d.name !== 'index.md',
    );
    const pages = docs.map((d) => {
      const okf = (d.metadata as Record<string, unknown> | undefined)?.['okf'];
      const o = okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : {};
      return {
        name: d.name,
        ...(typeof o['path'] === 'string' ? { path: o['path'] } : {}),
        ...(typeof o['description'] === 'string' ? { description: o['description'] } : {}),
        ...(Array.isArray(o['categories'])
          ? { categories: (o['categories'] as unknown[]).filter((x): x is string => typeof x === 'string') }
          : {}),
      };
    });
    return c.json({ markdown: buildOkfIndex(pages) }, 200);
  });

  // M26 — the agent-written log.md changelog.
  app.get('/v1/wiki/log', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    if (typeof collectionId !== 'string' || collectionId === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const ws = getPrincipal(c).workspaceId;
    const [found] = (await deps.repository.listPage(ws, { collection_id: collectionId, name: 'log.md', limit: 1 })).items;
    const logDoc = found === undefined ? undefined : await deps.repository.get(ws, found.id);
    const rc = (logDoc?.metadata as Record<string, unknown> | undefined)?.['raw_content'];
    return c.json({ markdown: typeof rc === 'string' ? rc : '' }, 200);
  });

  // M26 — OKF bundle export: a zip-slip-safe .tar.gz of the materialized virtual tree.
  app.get('/v1/wiki/bundle', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    if (typeof collectionId !== 'string' || collectionId === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const ws = getPrincipal(c).workspaceId;
    const docs = (await deps.repository.list(ws, { collection_id: collectionId })).filter(
      (d) => d.source_type === 'wiki' && d.name !== 'index.md',
    );
    const pages = docs.map((d) => {
      const meta = (d.metadata as Record<string, unknown> | undefined) ?? {};
      const okf = meta['okf'];
      const o = okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : {};
      const body = typeof meta['raw_content'] === 'string' ? (meta['raw_content']) : '';
      return {
        name: d.name,
        body,
        ...(typeof o['type'] === 'string' ? { type: o['type'] } : {}),
        ...(typeof o['title'] === 'string' ? { title: o['title'] } : {}),
        ...(typeof o['description'] === 'string' ? { description: o['description'] } : {}),
        ...(Array.isArray(o['tags'])
          ? { tags: (o['tags'] as unknown[]).filter((x): x is string => typeof x === 'string') }
          : {}),
        ...(typeof o['path'] === 'string' ? { path: o['path'] } : {}),
        ...(Array.isArray(o['categories'])
          ? { categories: (o['categories'] as unknown[]).filter((x): x is string => typeof x === 'string') }
          : {}),
      };
    });
    const entries = buildBundleEntries(pages);
    const dir = await mkdtemp(join(tmpdir(), 'okf-bundle-'));
    try {
      for (const e of entries) {
        const full = join(dir, e.path);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, e.content, 'utf8');
      }
      // tar 8 returns a web ReadableStream; read it whole before `dir` is removed below.
      const archive = await new Response(
        tarCreate({ gzip: true, cwd: dir }, entries.map((e) => e.path)),
      ).arrayBuffer();
      c.header('Content-Type', 'application/gzip');
      c.header('Content-Disposition', 'attachment; filename="okf-wiki-bundle.tar.gz"');
      return c.body(archive, 200);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });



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
    // F-dom-pipe-NEW-1 absorbed (re-review HIGH): reject empty content BEFORE
    // enqueuing — otherwise the worker would silently transition the doc to
    // status='ready' with 0 chunks (fake-ready). F-dom-pipe-PASS2-1: trim BEFORE
    // the length check so whitespace-only payloads are also rejected.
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
    // r4-api-worker-pipeline-wiring: persist raw_content in metadata so the
    // worker's parseStage can read it. Bounded by MAX_RAW_CONTENT_BYTES.
    const callerMetadata: Record<string, unknown> =
      body.metadata !== undefined && typeof body.metadata === 'object'
        ? { ...body.metadata }
        : {};
    // #103 — `ocr_gap` is a server-authoritative ingest signal; never caller-set.
    delete callerMetadata['ocr_gap'];
    delete callerMetadata['page_starts'];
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
    // M4 (review F-1) — unified tier resolution across ALL surfaces via resolveIngestMode.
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
    // #104: url ingest is text-only — a binary document (PDF) fetched here would
    // decode to garbage and silently false-succeed. Fail-fast with a typed 422 that
    // points the caller at the multipart path (which runs ocr_gap detection).
    const binaryReject = rejectBinaryUrlContent(c, content) ?? emptyUrlResponse(c, content);
    if (binaryReject !== undefined) return binaryReject;
    const hash = sha256(content);
    // F#2 (code review 2026-06-13): persist the already-fetched content as
    // metadata.raw_content so the default worker can parse a source_type='url'
    // doc without re-fetching.
    const callerMetadata: Record<string, unknown> =
      body.metadata !== undefined && typeof body.metadata === 'object' ? { ...body.metadata } : {};
    // #103 — `ocr_gap` is a server-authoritative ingest signal; never caller-set.
    delete callerMetadata['ocr_gap'];
    delete callerMetadata['page_starts'];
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
    );
  });

  app.get('/v1/documents', requireScopeOnPrincipal('rag:read'), async (c) => {
    const collectionId = c.req.query('collection_id');
    const { limit, offset } = parseOffsetPagination(c.req.query('limit'), c.req.query('offset'));
    const after = parseListCursor(c.req.query('cursor'));
    if (after === 'invalid') return invalidCursor(c);
    const workspaceId = getPrincipal(c).workspaceId;
    const filters = DocumentFiltersSchema.safeParse({
      kind: c.req.query('kind'),
      status: c.req.query('status'),
      updated_since: c.req.query('updated_since'),
      owner_id: c.req.query('owner_id'),
      verification: c.req.query('verification'),
    });
    if (!filters.success) {
      const [issue] = filters.error.issues;
      return c.json({ error: 'invalid_filter', field: issue?.path[0], detail: issue?.message }, 400);
    }
    const scope = { ...filters.data, ...(collectionId === undefined ? {} : { collection_id: collectionId }) };
    const [page, total] = await Promise.all([
      deps.repository.listPage(workspaceId, { ...scope, limit, offset, ...(after === undefined ? {} : { after }) }),
      deps.repository.count(workspaceId, scope),
    ]);
    c.header('X-Total-Count', String(total));
    return c.json(page, 200);
  });

  app.get('/v1/documents/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);
    return c.json(doc, 200);
  });

  app.patch('/v1/documents/:id', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    let body: z.infer<typeof PatchDocumentSchema>;
    try {
      body = await readJsonBody(c, PatchDocumentSchema);
    } catch (err) {
      return c.json({ error: 'validation_error', details: (err as { zodErrors?: unknown }).zodErrors }, 422);
    }
    const workspaceId = getPrincipal(c).workspaceId;
    const doc = await deps.repository.get(workspaceId, id);
    if (doc === undefined) return notFound(c, id);

    const { name, metadata, owner_id: ownerId } = body;
    if (metadata !== undefined) {
      // #103: `ocr_gap` belongs to ingest detection. A PATCH that sends it is not refused.
      delete metadata['ocr_gap'];
      const keys = changedReservedKeys(doc.metadata, metadata);
      if (keys.length > 0) {
        return c.json(
          {
            error: 'reserved_metadata_key',
            keys,
            detail: 'these keys are written by the server; use the ingest endpoints to change the content',
          },
          422,
        );
      }
    }
    const outcome = await deps.repository.updateIfUnchanged(
      workspaceId,
      id,
      {
        ...(name === undefined ? {} : { name }),
        ...(metadata === undefined ? {} : { caller_metadata: metadata }),
        ...(ownerId === undefined ? {} : { owner_id: ownerId }),
      },
      {},
      relinkAfterRename(deps.queue, doc, name, requestAuthor(c)),
    );
    if (outcome.outcome !== 'updated') return notFound(c, id);
    return c.json(outcome.document, 200);
  });

  app.delete('/v1/documents/:id', requireScopeOnPrincipal('rag:delete'), async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(getPrincipal(c).workspaceId, id);
    if (doc === undefined) return notFound(c, id);

    const cancellable = isCancellable(doc.status);

    // F-arch-2 / F-pipe-7 fix: cancel in-flight pg-boss job BEFORE the atomic
    // delete. Best-effort: failure to cancel does NOT block the delete
    // (state-machine + worker self-abort still preserve correctness).
    if (cancellable && deps.queue !== undefined) {
      const rawJobId = doc.metadata['job_id'];
      const jobId = typeof rawJobId === 'string' ? rawJobId : undefined;
      if (jobId !== undefined) {
        try {
          // pg-boss v10 cancel signature: cancel(name, id)
          await deps.queue.cancel(queueNameOf(laneFor(doc.metadata, 'import')), jobId);
        } catch {
          // best-effort: log + continue with delete
        }
      }
    }

    const toTrash = deps.trash !== undefined && doc.source_type === 'wiki' && c.req.query('permanent') !== 'true';
    // EC-3 + F-db-2 fix: atomic transition + delete via deleteAtomic.
    const ok = toTrash
      ? await deps.trash.deletePage(getPrincipal(c).workspaceId, id)
      : await deps.repository.deleteAtomic(getPrincipal(c).workspaceId, id, cancellable);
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

  // F-arch-3 fix: POST /v1/documents/:id/retry — re-enqueue a job for the failed
  // doc; worker reads checkpoints + skips completed stages. Only doc.status='failed'
  // qualifies; other states return 422.
  app.post('/v1/documents/:id/retry', requireScopeOnPrincipal('rag:write'), async (c) => {
    if (deps.queue === undefined) return queueUnavailable(c);
    const id = c.req.param('id');
    const { workspaceId } = getPrincipal(c);
    const doc = await deps.repository.get(workspaceId, id);
    if (doc === undefined) return notFound(c, id);
    const stuck =
      (doc.status === 'pending' || doc.status === 'processing') && !(await deps.repository.hasLiveJob(workspaceId, id));
    if (doc.status !== 'failed' && !stuck) {
      return c.json(
        {
          error: 'not_retryable',
          status: doc.status,
          detail: 'only a document that failed, or that no job is working on, can be retried',
        },
        422,
      );
    }
    // Per ADR D6 retry semantics, the doc is "resurrected" to processing
    // (skipping pending since the doc already exists). The retry endpoint owns
    // the exception and writes directly. Worker on pickup reads checkpoints and
    // skips completed stages.
    if (doc.status !== 'processing') await deps.repository.update(workspaceId, id, { status: 'processing' });
    await enqueueIngestJob(workspaceId, deps.queue, deps.repository, doc, 'edit');
    const updated = await deps.repository.get(workspaceId, id);
    return c.json(updated, 202);
  });

  // File-write surfaces (multipart upload + PUT re-ingest) — issue #83 extraction.
  registerMultipartUploadRoute(app, deps);
  registerReingestRoutes(app, deps);
}
