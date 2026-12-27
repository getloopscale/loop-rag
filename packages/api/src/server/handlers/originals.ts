/** The file a document was uploaded as (#423): `GET .../original` and `POST .../reprocess`. */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { OriginalStorageError, type Originals } from '../originals/originals.js';

import { documentDeleting, readJsonBody } from './_internal/helpers.js';
import { storageUnavailable } from './_internal/keep-original.js';
import { replaceWithFile, type ReplaceWithFileDeps } from './_internal/replace-with-file.js';
import { notFound, queueUnavailable, resolveIngestMode } from './documents-ingest-shared.js';

/** Long enough to start the download, and short for an address anyone can use. */
const URL_SECONDS = 5 * 60;

export interface OriginalsRoutesDeps extends Omit<ReplaceWithFileDeps, 'queue'> {
  readonly queue?: ReplaceWithFileDeps['queue'] | undefined;
  readonly originals?: Originals | undefined;
}

const Error = z.object({ error: z.string() }).passthrough();
const jsonError = (description: string) => ({ description, content: { 'application/json': { schema: Error } } });
const Original = z.object({
  url: z.string().openapi({ description: 'Downloads the file without a key, until `expires_at`' }),
  expires_at: z.string(),
  name: z.string(),
  mime: z.string(),
  size_bytes: z.number().int(),
  sha256: z.string(),
});
const params = z.object({ id: z.string() });
const security = [{ bearerAuth: [] }];

const routeDefs = [
  createRoute({
    method: 'get', path: '/v1/documents/{id}/original', security, tags: ['documents'], request: { params },
    responses: {
      200: { description: 'The file as it was uploaded', content: { 'application/json': { schema: Original } } },
      404: jsonError('No such document, or its file was not kept'),
    },
  }),
  createRoute({
    method: 'post', path: '/v1/documents/{id}/reprocess', security, tags: ['documents'],
    request: {
      params,
      body: { required: false, content: { 'application/json': { schema: z.object({ ingest_mode: z.enum(['fast', 'hi_res']).optional() }) } } },
    },
    responses: {
      202: { description: 'The text is read again from the file, and indexed', content: { 'application/json': { schema: z.object({ id: z.string() }).passthrough() } } },
      404: jsonError('No such document, or its file was not kept'),
      409: jsonError('The document changed meanwhile, or is being deleted'),
      422: jsonError('Invalid mode, or the file cannot be read'),
      503: jsonError('The queue or the storage is not available'),
    },
  }),
];

export function registerOriginalsRoutes(app: OpenAPIHono, deps: OriginalsRoutesDeps): void {
  for (const def of routeDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/documents/:id/original', requireScopeOnPrincipal('rag:read'), async (c) => {
    const { workspaceId } = getPrincipal(c);
    const id = c.req.param('id');
    if ((await deps.repository.get(workspaceId, id)) === undefined) return notFound(c, id);
    const original = await deps.originals?.ofDocument(workspaceId, id);
    if (deps.originals === undefined || original === undefined) return c.json({ error: 'original_not_found', id }, 404);
    const expiresAt = new Date(Date.now() + URL_SECONDS * 1000);
    const url = await deps.originals.signedUrl(workspaceId, original, URL_SECONDS);
    const { name, mime, size_bytes, sha256 } = original;
    c.header('Cache-Control', 'no-store');
    return c.json({ url, expires_at: expiresAt.toISOString(), name, mime, size_bytes, sha256 });
  });

  app.post('/v1/documents/:id/reprocess', requireScopeOnPrincipal('rag:write'), async (c) => {
    const { queue, originals } = deps;
    if (queue === undefined) return queueUnavailable(c);
    const { workspaceId } = getPrincipal(c);
    const id = c.req.param('id');
    const doc = await deps.repository.get(workspaceId, id);
    if (doc === undefined) return notFound(c, id);
    if (doc.status === 'deleting') return documentDeleting(c, id);
    const body = (await c.req.text()) === '' ? {} : await readJsonBody<{ ingest_mode?: unknown }>(c);
    const mode = resolveIngestMode(body.ingest_mode ?? doc.metadata['ingest_mode']);
    if (mode === null) return c.json({ error: 'invalid_ingest_mode', detail: 'ingest_mode must be fast or hi_res' }, 422);

    const original = await originals?.ofDocument(workspaceId, id);
    if (originals === undefined || original === undefined) return c.json({ error: 'original_not_found', id }, 404);
    try {
      const bytes = await originals.read(workspaceId, original);
      return await replaceWithFile(c, { ...deps, queue }, doc, { ...original, bytes }, mode, () => Promise.resolve(original.id));
    } catch (error) {
      if (error instanceof OriginalStorageError) return storageUnavailable(c, error);
      throw error;
    }
  });
}
