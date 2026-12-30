/**
 * Writes again the links that a new name of a wiki page broke (#356). The job goes in the transaction
 * of the rename. It reads the pages as they are when it runs, so running it twice changes nothing.
 */
import { createWikiRelinker } from 'looprag-core/pipeline';
import type PgBoss from 'pg-boss';

import { enqueueIngestJob } from '../ingest/resolve-ingest.js';
import type { Document, DocumentsRepository, EnqueueAfterUpdate } from '../store/documents-store.js';
import type { Author } from '../store/page-versions.js';
import type { WikiPagesReader } from '../store/wiki-pages.js';

import { JOB_NAMES } from './queue.js';

export interface WikiRelinkJob {
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly page_id: string;
  /** The name before. */
  readonly from: string;
  /** Who gave the page its new name. */
  readonly author?: Author;
}

const SEND_OPTIONS = Object.freeze({ retryLimit: 5, retryDelay: 5, retryBackoff: true });

/** The job of a page that gets another name, or nothing when the write leaves its name. */
export function relinkAfterRename(
  queue: Pick<PgBoss, 'send'> | undefined,
  page: Document,
  name: string | undefined,
  author: Author | undefined,
): EnqueueAfterUpdate | undefined {
  if (queue === undefined || page.source_type !== 'wiki' || name === undefined || name === page.name) return undefined;
  const job: WikiRelinkJob = {
    workspace_id: page.workspace_id, collection_id: page.collection_id, page_id: page.id, from: page.name,
    ...(author === undefined ? {} : { author }),
  };
  return (db) => queue.send(JOB_NAMES.WIKI_RELINK, job, { ...SEND_OPTIONS, ...(db === undefined ? {} : { db }) });
}

export interface WikiRelinkDeps {
  readonly pages: Pick<WikiPagesReader, 'list'>;
  readonly repository: DocumentsRepository;
  readonly queue: PgBoss;
}

/** How many times a page that somebody is editing is read again before the job is. */
const ATTEMPTS = 3;

/** Returns how many pages it changed. */
export async function relinkPages(
  { pages, repository, queue }: WikiRelinkDeps,
  { workspace_id: workspaceId, collection_id: collectionId, page_id: pageId, from, author }: WikiRelinkJob,
): Promise<number> {
  const all = await pages.list(workspaceId, collectionId);
  const renamed = all.find((page) => page.id === pageId);
  if (renamed === undefined || renamed.name === from) return 0;
  const relinker = createWikiRelinker(all, { pageId, from });
  const reason = { kind: 'page_renamed', page_id: pageId, from, to: renamed.name } as const;

  /** False when somebody changed the page in the meantime. */
  const rewrite = async (id: string): Promise<'changed' | 'same' | 'conflict'> => {
    const page = await repository.get(workspaceId, id);
    const text = page?.metadata['raw_content'];
    if (page === undefined || page.status === 'deleting' || typeof text !== 'string') return 'same';
    const next = relinker.relink(id, text);
    if (next === text) return 'same';
    const metadata: Record<string, unknown> = { ...page.metadata, raw_content: next };
    delete metadata['job_id'];
    const written = await repository.updateIfUnchanged(
      workspaceId,
      id,
      { status: 'pending', bump_version: true, separate_version: true, metadata, reason, ...(author === undefined ? {} : { author }) },
      { status: page.status, version: page.version },
    );
    if (written.outcome === 'not_found') return 'same';
    if (written.outcome === 'conflict') return 'conflict';
    await enqueueIngestJob(workspaceId, queue, repository, written.document, 'import');
    return 'changed';
  };

  let changed = 0;
  for (const id of relinker.pageIds) {
    let result = await rewrite(id);
    for (let attempt = 1; result === 'conflict' && attempt < ATTEMPTS; attempt += 1) result = await rewrite(id);
    if (result === 'conflict') throw new Error(`the page ${id} kept changing while its links were written`);
    if (result === 'changed') changed += 1;
  }
  return changed;
}
