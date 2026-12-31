/** The one way an existing wiki page gets a new text: an edit and a restore both come through here. */
import type { Context } from 'hono';

import { requestAuthor } from '../../auth/request-author.js';
import { getPrincipal } from '../../middleware/auth.js';
import { relinkAfterRename } from '../../queue/wiki-relink.js';
import type { Document } from '../../store/documents-store.js';
import { notFound, queueUnavailable, reextractElements, type DocumentsRoutesDeps } from '../documents-ingest-shared.js';

import {
  documentConflict,
  documentDeleting,
  enqueueFreshIngestJob,
  observedJobId,
  parseIfMatch,
  reingestMetadata,
  tryCancelActiveJob,
  versionEtag,
  versionMismatch,
  versionRequired,
} from './helpers.js';

export interface EditablePage {
  readonly page: Document;
  /** The version the caller read. Undefined when it takes any: then the last write wins. */
  readonly expectedVersion: number | undefined;
}

/** The page of the path when the request may change it, or the answer that refuses the change. */
export async function findEditablePage(
  c: Context,
  deps: DocumentsRoutesDeps,
  id: string,
  { requireVersion = false }: { readonly requireVersion?: boolean } = {},
): Promise<EditablePage | Response> {
  if (deps.queue === undefined) return queueUnavailable(c);
  const page = await deps.repository.get(getPrincipal(c).workspaceId, id);
  if (page === undefined || page.source_type !== 'wiki') return c.json({ error: 'wiki_page_not_found' }, 404);
  if (page.status === 'deleting') return documentDeleting(c, id);

  const header = c.req.header('if-match');
  if (header === undefined && requireVersion) return versionRequired(c, id, page.version);
  const expectedVersion = parseIfMatch(header);
  if (expectedVersion === 'invalid') {
    return c.json(
      { error: 'invalid_if_match', detail: 'If-Match must be the ETag of the page, for example "3", or *' },
      400,
    );
  }
  if (expectedVersion !== undefined && expectedVersion !== page.version) return versionMismatch(c, id, page.version);
  return { page, expectedVersion };
}

export async function saveWikiPage(
  c: Context,
  deps: DocumentsRoutesDeps,
  { page, expectedVersion }: EditablePage,
  next: {
    readonly name: string;
    /** Without the frontmatter, which goes in `okf`. */
    readonly content: string;
    readonly okf: unknown;
    /** Keeps the version before apart, whoever wrote it and however recent it is. */
    readonly separateVersion?: boolean;
  },
): Promise<Response> {
  const { workspaceId } = getPrincipal(c);
  const { id } = page;
  const author = requestAuthor(c);
  const outcome = await deps.repository.updateIfUnchanged(
    workspaceId,
    id,
    {
      status: 'pending',
      bump_version: true,
      name: next.name,
      metadata: reingestMetadata(page.metadata, { raw_content: next.content, content_type: 'text', okf: next.okf }),
      separate_version: next.separateVersion === true,
      ...(author === undefined ? {} : { author }),
    },
    { status: page.status, jobId: observedJobId(page.metadata), version: page.version },
    relinkAfterRename(deps.queue, page, next.name, author),
  );
  if (outcome.outcome === 'not_found') return notFound(c, id);
  if (outcome.outcome === 'conflict') {
    const current = await deps.repository.get(workspaceId, id);
    if (current === undefined) return notFound(c, id);
    return expectedVersion !== undefined && current.version !== expectedVersion
      ? versionMismatch(c, id, current.version)
      : documentConflict(c, id);
  }

  await tryCancelActiveJob(page.status, page.metadata, deps.queue);
  await enqueueFreshIngestJob(c, deps.repository, deps.queue, id);
  await reextractElements(deps, workspaceId, id, page.collection_id, next.content, 'text');
  const updated = await deps.repository.get(workspaceId, id);
  c.header('ETag', versionEtag(outcome.document.version));
  return c.json(updated, 202);
}
