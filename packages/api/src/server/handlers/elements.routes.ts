/**
 * r4-api-elements T5.1 — OpenAPI route defs for the read-only elements API
 * (register-only, ADR D1 from r4-api-openapi-public: handlers stay plain
 * `app.get`; these defs only populate /v1/openapi.json). Co-located out of
 * elements.ts to keep each file within the size budget.
 */
import { createRoute, z as oz } from '@hono/zod-openapi';

const SEC = [{ bearerAuth: [] }];

const oElement = oz.object({
  id: oz.string(),
  document_id: oz.string(),
  index: oz.number(),
  kind: oz.string(),
  location: oz.object({}).passthrough(),
}).passthrough();
const oErr = oz.object({ error: oz.string() }).passthrough();

export const elementsRouteDefs = [
  createRoute({
    method: 'get', path: '/v1/documents/{doc_id}/elements', security: SEC, tags: ['elements'],
    request: {
      params: oz.object({ doc_id: oz.string() }),
      query: oz.object({ limit: oz.string().optional(), cursor: oz.string().optional() }),
    },
    responses: {
      200: { description: 'Paginated elements for the document', content: { 'application/json': { schema: oz.object({ items: oz.array(oElement), next_cursor: oz.number().nullable() }) } } },
      404: { description: 'Document not found', content: { 'application/json': { schema: oErr } } },
      422: { description: 'Invalid cursor', content: { 'application/json': { schema: oErr } } },
    },
  }),
  createRoute({
    method: 'get', path: '/v1/elements/{id}', security: SEC, tags: ['elements'],
    request: { params: oz.object({ id: oz.string() }) },
    responses: {
      200: { description: 'Element', content: { 'application/json': { schema: oElement } } },
      404: { description: 'Element not found', content: { 'application/json': { schema: oErr } } },
    },
  }),
];
