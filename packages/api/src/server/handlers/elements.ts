/**
 * r4-api-elements T5.1 — read-only `/v1/.../elements` handlers, mirroring the
 * chunks slice exactly (cursor pagination on `index`, document-ownership 404
 * workspace gate, register-only OpenAPI). The ingest orchestrator is the sole
 * writer; this interface exposes only reads (ADR D1/D3).
 */
import type { OpenAPIHono } from '@hono/zod-openapi';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { parseLimit } from '../shared/parse-limit.js';
import type { DocumentsRepository } from '../store/documents-store.js';
import type { ElementsRepository } from '../store/elements-store.js';

import { elementsRouteDefs } from './elements.routes.js';

export function registerElementsRoutes(
  app: OpenAPIHono,
  repository: ElementsRepository,
  // Elements have no own workspace_id; they inherit ownership from the parent
  // document (mirrors chunks). The gate resolves the parent doc per request.
  documentsRepo: DocumentsRepository,
): void {
  for (const def of elementsRouteDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/documents/:doc_id/elements', requireScopeOnPrincipal('rag:read'), async (c) => {
    const docId = c.req.param('doc_id');
    const limit = parseLimit(c.req.query('limit'));
    const cursorRaw = c.req.query('cursor');
    const cursor = cursorRaw !== undefined ? Number.parseInt(cursorRaw, 10) : null;
    if (cursorRaw !== undefined && (!Number.isFinite(cursor) || cursor === null)) {
      return c.json({ error: 'invalid_cursor', message: 'cursor must be a valid integer (element index)' }, 422);
    }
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

  app.get('/v1/elements/:id', requireScopeOnPrincipal('rag:read'), async (c) => {
    const id = c.req.param('id');
    const element = await repository.getById(getPrincipal(c).workspaceId, id);
    if (element === null) {
      return c.json({ error: 'element_not_found', id }, 404);
    }
    // Workspace gate: verify the element's parent document is in the caller's
    // workspace; otherwise 404 (don't leak existence across workspaces).
    const doc = await documentsRepo.get(getPrincipal(c).workspaceId, element.document_id);
    if (doc === undefined) {
      return c.json({ error: 'element_not_found', id }, 404);
    }
    return c.json(element, 200);
  });
}
