/**
 * R4.1.7 T2.1 — `/v1/documents/{id}/chunks` + `/v1/chunks/{id}` read-only handlers.
 *
 * Per ADR D1: no mutation endpoints. Chunks are written by the ingest
 * pipeline (R4.1.3); this handler only reads.
 *
 * EC-1 absorbed: cursor pagination uses `index` as cursor key.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';

import { jsonErr } from '../_internal/handler-errors.js';
import { parseLimit } from '../lib/parse-limit.js';
import type { ChunksRepository } from '../store/chunks-store.js';

export function registerChunksRoutes(
  app: OpenAPIHono,
  repository: ChunksRepository,
): void {
  app.get('/v1/documents/:doc_id/chunks', async (c) => {
    const docId = c.req.param('doc_id');
    const limit = parseLimit(c.req.query('limit'));
    const cursorRaw = c.req.query('cursor');
    const cursor = cursorRaw !== undefined ? Number.parseInt(cursorRaw, 10) : null;
    if (cursorRaw !== undefined && (!Number.isFinite(cursor) || cursor === null)) {
      return jsonErr(c, 422, { error: 'invalid_cursor', message: 'cursor must be a valid integer (chunk index)' });
    }
    const page = await repository.listByDocumentId(docId, { limit, cursor });
    return c.json(page, 200);
  });

  app.get('/v1/chunks/:id', async (c) => {
    const id = c.req.param('id');
    const chunk = await repository.getById(id);
    if (chunk === null) {
      return jsonErr(c, 404, { error: 'chunk_not_found', id });
    }
    return c.json(chunk, 200);
  });
}
