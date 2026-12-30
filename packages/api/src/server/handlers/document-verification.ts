/** Somebody says that a document is right, and until when (#373). */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import { requestAuthor } from '../auth/request-author.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { DocumentsRepository } from '../store/documents-store.js';

import { askedBy } from './_internal/asked-by.js';
import { documentConflict, readJsonBody } from './_internal/helpers.js';
import { notFound } from './documents-ingest-shared.js';

const RequestSchema = z
  .object({
    version: z.number().int().min(1).openapi({ description: 'The version of the document that was read. Another one is refused.' }),
    until: z.string().datetime({ offset: true }).openapi({ description: 'The date of the next review.' }),
  })
  .strict();

const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { 'application/json': { schema } } });
const document = z.object({}).passthrough();
const problem = z.object({ error: z.string() }).passthrough();
const shared = { path: '/v1/documents/{id}/verification', security: [{ bearerAuth: [] }], tags: ['documents'] };
const params = z.object({ id: z.string() });

const routes = [
  createRoute({
    ...shared, method: 'put', request: { params, body: { content: { 'application/json': { schema: RequestSchema } } } },
    responses: {
      200: json('The document, verified by the person of the request. A new text takes the verification away.', document),
      403: json('An AI agent cannot verify', problem),
      404: json('Not found', problem),
      409: json('The document changed since that version', problem),
      422: json('No version, or a date that has passed', problem),
    },
  }),
  createRoute({
    ...shared, method: 'delete', request: { params },
    responses: { 200: json('The document, no longer verified', document), 404: json('Not found', problem) },
  }),
];

export function registerDocumentVerificationRoutes(app: OpenAPIHono, repository: DocumentsRepository): void {
  for (const route of routes) app.openAPIRegistry.registerPath(route);

  app.put('/v1/documents/:id/verification', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    // The point of it is that a person read the text.
    const by = requestAuthor(c)?.kind === 'agent' ? null : askedBy(c);
    if (by === null) return c.json({ error: 'person_required', detail: 'only a person can verify a document' }, 403);
    const parsed = RequestSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      return c.json({ error: 'validation_error', field: issue?.path.join('.'), detail: issue?.message }, 422);
    }
    const { version, until: untilText } = parsed.data;
    const until = new Date(untilText);
    if (until.getTime() <= Date.now()) return c.json({ error: 'validation_error', field: 'until', detail: 'the date has passed' }, 422);
    const written = await repository.updateIfUnchanged(getPrincipal(c).workspaceId, id, { verification: { by, until } }, { version });
    if (written.outcome === 'not_found') return notFound(c, id);
    return written.outcome === 'conflict' ? documentConflict(c, id) : c.json(written.document, 200);
  });

  app.delete('/v1/documents/:id/verification', requireScopeOnPrincipal('rag:write'), async (c) => {
    const id = c.req.param('id');
    const updated = await repository.update(getPrincipal(c).workspaceId, id, { verification: null });
    return updated === undefined ? notFound(c, id) : c.json(updated, 200);
  });
}
