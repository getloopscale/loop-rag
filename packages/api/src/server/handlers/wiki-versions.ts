/** The history of a wiki page: list its versions, read one, compare two and restore one (#344). */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { structuredPatch } from 'diff';
import type { Context } from 'hono';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { Document } from '../store/documents-store.js';
import type { PageVersion, PageVersionSummary, PageVersionsReader } from '../store/page-versions.js';

import { parseOffsetPagination, readJsonBody } from './_internal/helpers.js';
import { findEditablePage, saveWikiPage } from './_internal/save-wiki-page.js';
import type { DocumentsRoutesDeps } from './documents-ingest-shared.js';

/** The comparison runs on the thread that serves every request, so it gives up after this. */
const DIFF_TIMEOUT_MS = 500;
const CONTEXT_LINES = 3;

const security = [{ bearerAuth: [] }];
const problem = z.object({ error: z.string() }).passthrough();
const authorSchema = z.object({ kind: z.enum(['user', 'api_key', 'agent']), id: z.string() }).nullable();
const summarySchema = z.object({
  version: z.number(),
  name: z.string(),
  author: authorSchema,
  reason: z
    .object({ kind: z.literal('page_renamed'), page_id: z.string(), from: z.string(), to: z.string() })
    .nullable()
    .openapi({ description: 'Why the server wrote the version: a page it links to has a new name. Null when a person or a program wrote it.' }),
  created_at: z.string(),
});
const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const pageParams = z.object({ id: z.string() });
const notFoundAnswer = json('The page or the version does not exist', problem);

const routes = [
  createRoute({
    method: 'get', path: '/v1/wiki/pages/{id}/versions', security, tags: ['wiki'],
    request: { params: pageParams, query: z.object({ limit: z.string().optional(), before: z.string().optional() }) },
    responses: {
      200: json(
        'The versions of the page, the newest first. The first one is the page as it is now.',
        z.object({ items: z.array(summarySchema), next_before: z.number().nullable() }),
      ),
      404: notFoundAnswer,
    },
  }),
  createRoute({
    method: 'get', path: '/v1/wiki/pages/{id}/versions/{version}', security, tags: ['wiki'],
    request: { params: pageParams.extend({ version: z.string() }) },
    responses: {
      200: json('One version', summarySchema.extend({ content: z.string(), okf: z.record(z.string(), z.unknown()).nullable() })),
      404: notFoundAnswer,
    },
  }),
  createRoute({
    method: 'get', path: '/v1/wiki/pages/{id}/diff', security, tags: ['wiki'],
    request: { params: pageParams, query: z.object({ from: z.string(), to: z.string().optional() }) },
    responses: {
      200: json(
        'The lines that changed. A line starts with "-" when it was removed, "+" when it was added and a space when it is the same.',
        z.object({
          from: z.number(),
          to: z.number(),
          hunks: z.array(
            z.object({
              from_line: z.number(), from_count: z.number(), to_line: z.number(), to_count: z.number(),
              lines: z.array(z.string()),
            }),
          ),
        }),
      ),
      404: notFoundAnswer,
      422: json('The versions are too different to compare', problem),
    },
  }),
  createRoute({
    method: 'post', path: '/v1/wiki/pages/{id}/restore', security, tags: ['wiki'],
    request: { params: pageParams, body: { content: { 'application/json': { schema: z.object({ version: z.number().int() }) } } } },
    responses: {
      202: json('The page has the text of that version, as a new version', z.object({}).passthrough()),
      404: notFoundAnswer,
      412: json('The page changed after the version in If-Match', problem),
      422: json('No version in the body', problem),
      503: json('Queue unavailable', problem),
    },
  }),
];

const parseVersion = (raw: string | undefined): number | undefined =>
  raw !== undefined && /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : undefined;

/** The page as it is now. A page not edited since versions exist has only this one. */
const currentVersion = (page: Document): PageVersion => {
  const { raw_content: content, okf } = page.metadata;
  return {
    version: page.version,
    name: page.name,
    author: null,
    reason: null,
    created_at: page.updated_at,
    content: typeof content === 'string' ? content : '',
    okf: okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : null,
  };
};

export interface WikiVersionsDeps extends DocumentsRoutesDeps {
  readonly versions: PageVersionsReader;
}

export function registerWikiVersionsRoutes(app: OpenAPIHono, deps: WikiVersionsDeps): void {
  for (const route of routes) app.openAPIRegistry.registerPath(route);

  const findPage = async (c: Context, id: string): Promise<Document | undefined> => {
    const page = await deps.repository.get(getPrincipal(c).workspaceId, id);
    return page?.source_type === 'wiki' ? page : undefined;
  };
  const findVersion = async (page: Document, version: number | undefined): Promise<PageVersion | undefined> => {
    if (version === undefined) return undefined;
    const stored = await deps.versions.getVersion(page.workspace_id, page.id, version);
    return stored ?? (version === page.version ? currentVersion(page) : undefined);
  };
  const pageNotFound = (c: Context): Response => c.json({ error: 'wiki_page_not_found' }, 404);
  const versionNotFound = (c: Context): Response => c.json({ error: 'version_not_found' }, 404);

  app.get('/v1/wiki/pages/:id/versions', requireScopeOnPrincipal('rag:read'), async (c) => {
    const page = await findPage(c, c.req.param('id'));
    if (page === undefined) return pageNotFound(c);
    const { limit } = parseOffsetPagination(c.req.query('limit'), undefined);
    const before = parseVersion(c.req.query('before'));
    const stored = await deps.versions.listVersions(page.workspace_id, page.id, { before, limit: limit + 1 });
    const found: PageVersionSummary[] =
      before === undefined && stored[0]?.version !== page.version
        ? [(({ version, name, author, reason, created_at }) => ({ version, name, author, reason, created_at }))(currentVersion(page)), ...stored]
        : stored;
    const items = found.slice(0, limit);
    return c.json({ items, next_before: found.length > limit ? (items[items.length - 1]?.version ?? null) : null }, 200);
  });

  app.get('/v1/wiki/pages/:id/versions/:version', requireScopeOnPrincipal('rag:read'), async (c) => {
    const page = await findPage(c, c.req.param('id'));
    if (page === undefined) return pageNotFound(c);
    const found = await findVersion(page, parseVersion(c.req.param('version')));
    if (found === undefined) return versionNotFound(c);
    const { version, name, author, reason, created_at, content, okf } = found;
    return c.json({ version, name, author, reason, created_at, content, okf }, 200);
  });

  app.get('/v1/wiki/pages/:id/diff', requireScopeOnPrincipal('rag:read'), async (c) => {
    const page = await findPage(c, c.req.param('id'));
    if (page === undefined) return pageNotFound(c);
    const toRaw = c.req.query('to');
    const from = await findVersion(page, parseVersion(c.req.query('from')));
    const to = await findVersion(page, toRaw === undefined ? page.version : parseVersion(toRaw));
    if (from === undefined || to === undefined) return versionNotFound(c);
    const patch = structuredPatch('', '', from.content, to.content, undefined, undefined, {
      context: CONTEXT_LINES,
      timeout: DIFF_TIMEOUT_MS,
    });
    if (patch === undefined) {
      return c.json({ error: 'diff_too_large', detail: 'the versions are too different to compare; read each of them' }, 422);
    }
    const hunks = patch.hunks.map((hunk) => ({
      from_line: hunk.oldStart,
      from_count: hunk.oldLines,
      to_line: hunk.newStart,
      to_count: hunk.newLines,
      lines: hunk.lines,
    }));
    return c.json({ from: from.version, to: to.version, hunks }, 200);
  });

  app.post('/v1/wiki/pages/:id/restore', requireScopeOnPrincipal('rag:write'), async (c) => {
    const editable = await findEditablePage(c, deps, c.req.param('id'));
    if (editable instanceof Response) return editable;
    const body = await readJsonBody<{ version?: unknown }>(c);
    if (typeof body.version !== 'number' || !Number.isInteger(body.version)) {
      return c.json({ error: 'invalid_version', detail: 'version must be the number of a version of the page' }, 422);
    }
    const found = await findVersion(editable.page, body.version);
    if (found === undefined) return versionNotFound(c);
    return saveWikiPage(c, deps, editable, {
      name: found.name,
      content: found.content,
      okf: found.okf ?? editable.page.metadata['okf'],
      separateVersion: true,
    });
  });
}
