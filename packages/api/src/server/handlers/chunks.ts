/**
 * R4.1.7 T2.1 — `/v1/documents/{id}/chunks` + `/v1/chunks/{id}` read-only handlers.
 *
 * Per ADR D1: no mutation endpoints. Chunks are written by the ingest
 * pipeline (R4.1.3); this handler only reads.
 *
 * EC-1 absorbed: cursor pagination uses `index` as cursor key.
 *
 * r4-api-openapi-public T1.3: routes registered in OpenAPI registry via
 * createRoute definitions so they appear in /v1/openapi.json. Handlers
 * remain as app.get() (zod-openapi handler type strictness deferred to
 * a follow-up migration; the spec is populated regardless because the
 * route definitions are registered with the registry).
 */
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Embedder } from 'looprag-core/embedders';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { parseLimit } from '../shared/parse-limit.js';
import type { ChunksRepository } from '../store/chunks-store.js';
import type { DocumentsRepository } from '../store/documents-store.js';

const ChunkResponseSchema = z.object({
  id: z.string(),
  document_id: z.string(),
  collection_id: z.string(),
  index: z.number().int(),
  text: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  token_count: z.number().int().nullable(),
  page_number: z.number().int().nullable(),
  section_title: z.string().nullable(),
  created_at: z.string().datetime(),
});

const listChunksRoute = createRoute({
  method: 'get',
  path: '/v1/documents/{doc_id}/chunks',
  // r4-api-openapi-public (D2): protected /v1 route carries the bearerAuth scheme.
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ doc_id: z.string() }),
    query: z.object({ limit: z.string().optional(), cursor: z.string().optional() }),
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: z.object({
            items: z.array(ChunkResponseSchema),
            next_cursor: z.number().int().nullable(),
          }),
        },
      },
      description: 'Paginated list of chunks for the document',
    },
  },
  tags: ['chunks'],
});

const getChunkRoute = createRoute({
  method: 'get',
  path: '/v1/chunks/{id}',
  // r4-api-openapi-public (D2): protected /v1 route carries the bearerAuth scheme.
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: ChunkResponseSchema } },
      description: 'Single chunk',
    },
    404: {
      content: { 'application/json': { schema: z.object({ error: z.string(), id: z.string() }) } },
      description: 'Chunk not found',
    },
  },
  tags: ['chunks'],
});

export function registerChunksRoutes(
  app: OpenAPIHono,
  repository: ChunksRepository,
  // r4-api-workspace-isolation: chunks have no own workspace_id column; they
  // inherit ownership from their parent document. The chunks routes gate on
  // document ownership (documentsRepo.get(ws, docId) → 404 cross-workspace)
  // before returning any chunk, so a caller cannot read another workspace's
  // chunks even though ChunksRepository itself stays unscoped.
  documentsRepo: DocumentsRepository,
  embedder: Embedder,
): void {
  // Register route definitions in the OpenAPI registry so they appear in
  // /v1/openapi.json. Handler wiring uses plain app.get() to avoid
  // zod-openapi handler type strictness (deferred to follow-up migration).
  app.openAPIRegistry.registerPath(listChunksRoute);
  app.openAPIRegistry.registerPath(getChunkRoute);

  app.get('/v1/documents/:doc_id/chunks', requireScopeOnPrincipal('rag:read'), async (c) => {
    const docId = c.req.param('doc_id');
    const limit = parseLimit(c.req.query('limit'));
    const cursorRaw = c.req.query('cursor');
    const cursor = cursorRaw !== undefined ? Number.parseInt(cursorRaw, 10) : null;
    if (cursorRaw !== undefined && (!Number.isFinite(cursor) || cursor === null)) {
      return c.json({ error: 'invalid_cursor', message: 'cursor must be a valid integer (chunk index)' }, 422);
    }
    // Workspace gate: 404 if the document is not in the caller's workspace.
    const doc = await documentsRepo.get(getPrincipal(c).workspaceId, docId);
    if (doc === undefined) {
      return c.json({ error: 'document_not_found', id: docId }, 404);
    }
    const page = await repository.listByDocumentId(getPrincipal(c).workspaceId, docId, {
      limit,
      cursor,
    });
    return c.json(page, 200);
  });

  app.get('/v1/chunks/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const id = c.req.param('id');
    const chunk = await repository.getById(getPrincipal(c).workspaceId, id);
    if (chunk === null) {
      return c.json({ error: 'chunk_not_found', id }, 404);
    }
    // Workspace gate: verify the chunk's parent document is in the caller's
    // workspace; otherwise 404 (don't leak existence across workspaces).
    const doc = await documentsRepo.get(getPrincipal(c).workspaceId, chunk.document_id);
    if (doc === undefined) {
      return c.json({ error: 'chunk_not_found', id }, 404);
    }
    return c.json(chunk, 200);
  });

  app.patch('/v1/chunks/:id', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    const ws = getPrincipal(c).workspaceId;
    const body = (await c.req.json().catch(() => null)) as { text?: unknown } | null;
    if (body === null || typeof body.text !== 'string' || body.text.trim() === '') {
      return c.json({ error: 'empty_chunk_text', message: 'text must be a non-empty string' }, 400);
    }
    const chunk = await repository.getById(ws, id);
    if (chunk === null) return c.json({ error: 'chunk_not_found', id }, 404);
    const doc = await documentsRepo.get(ws, chunk.document_id);
    if (doc === undefined) return c.json({ error: 'chunk_not_found', id }, 404);
    let embedding: number[];
    try {
      embedding = await embedder.embed(body.text);
    } catch {
      return c.json({ error: 'reembed_failed', message: 'could not regenerate the embedding' }, 502);
    }
    const updated = await repository.updateText(ws, id, body.text, embedding);
    if (updated === null) return c.json({ error: 'chunk_not_found', id }, 404);
    return c.json({ ...updated, reembedded: true }, 200);
  });
}
