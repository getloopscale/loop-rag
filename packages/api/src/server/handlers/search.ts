/**
 * `POST /v1/search`: the documents of the workspace whose name or text has the words, in one request
 * for every collection. It is for going to a document, so it is not counted in the analytics as a
 * retrieval. It is a POST so the words stay out of the access logs.
 */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { WorkspaceSearch } from '../store/workspace-search.js';

import { readJsonBody } from './_internal/helpers.js';

const SearchRequestSchema = z
  .object({
    // Postgres refuses the NUL character in a text.
    query: z.string().trim().min(1).max(256).regex(/^[^\0]*$/),
    limit: z.number().int().min(1).max(50).default(12),
  })
  .strict();

const FoundDocumentSchema = z.object({
  id: z.string(),
  name: z.string(),
  collection_id: z.string(),
  source_type: z.string(),
  verification: z.enum(['unverified', 'verified', 'review_due']),
  passage: z.object({ id: z.string(), text: z.string() }).nullable().openapi({
    description: 'The best passage with the words. Null when the name of the document has them.',
  }),
});

const errorSchema = z.object({ error: z.string() }).passthrough();

const searchRoute = createRoute({
  method: 'post',
  path: '/v1/search',
  security: [{ bearerAuth: [] }],
  tags: ['search'],
  request: { body: { content: { 'application/json': { schema: SearchRequestSchema } } } },
  responses: {
    200: {
      description: 'Documents of every collection, the ones found by name first.',
      content: { 'application/json': { schema: z.object({ items: z.array(FoundDocumentSchema), has_more: z.boolean() }) } },
    },
    403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: errorSchema } } },
    422: { description: 'validation_error', content: { 'application/json': { schema: errorSchema } } },
  },
});

export function registerSearchRoutes(app: OpenAPIHono, search: WorkspaceSearch): void {
  app.openAPIRegistry.registerPath(searchRoute);

  app.post('/v1/search', requireScopeOnPrincipal('rag:read'), async (c) => {
    let body: z.infer<typeof SearchRequestSchema>;
    try {
      body = SearchRequestSchema.parse(await readJsonBody(c));
    } catch (err) {
      if (err instanceof z.ZodError) return c.json({ error: 'validation_error', details: err.issues }, 422);
      throw err;
    }
    return c.json(await search.search(getPrincipal(c).workspaceId, body.query, body.limit));
  });
}
