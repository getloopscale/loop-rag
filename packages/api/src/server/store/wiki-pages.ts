/** The pages of a wiki with the links they have. */
import { isFolderMarker, parseWikilinks, type LinkedPage, type WikiLink } from 'looprag-core/pipeline';
import type { Pool } from 'pg';

import type { DocumentsRepository } from './documents-store.js';

export interface WikiPagesReader {
  /** Every page of a collection, by name. The page that keeps an empty folder is left out. */
  list(workspaceId: string, collectionId: string): Promise<LinkedPage[]>;
}

export function createWikiPagesReader(pool: Pick<Pool, 'query'>): WikiPagesReader {
  return {
    async list(workspaceId, collectionId) {
      // The links are stored with the text. A page last saved before they were, or by the release
      // before that, has none: its text comes instead, when it has the mark of a link to a page.
      const { rows } = await pool.query<{ id: string; name: string; links: WikiLink[] | null; content: string | null }>(
        `SELECT d.id, d.name, t.links,
                CASE WHEN t.links IS NULL AND coalesce(t.content, d.metadata->>'raw_content') ~* '\\[\\[|\\.md'
                     THEN coalesce(t.content, d.metadata->>'raw_content') END AS content
           FROM documents d
           LEFT JOIN document_contents t
             ON t.workspace_id = d.workspace_id AND t.document_id = d.id AND t.version = d.version
          WHERE d.workspace_id = $1 AND d.collection_id = $2 AND d.source_type = 'wiki' AND d.status <> 'deleting'
            AND d.deleted_at IS NULL
          ORDER BY d.name, d.id`,
        [workspaceId, collectionId],
      );
      return rows
        .filter((page) => !isFolderMarker(page.name))
        .map(({ id, name, links, content }) => ({ id, name, links: links ?? parseWikilinks(content ?? '') }));
    },
  };
}

/** The same without a database, from the texts. */
export function wikiPagesOf(repository: Pick<DocumentsRepository, 'list'>): WikiPagesReader {
  return {
    async list(workspaceId, collectionId) {
      const documents = await repository.list(workspaceId, { collection_id: collectionId });
      return documents
        .filter((document) => document.source_type === 'wiki' && !isFolderMarker(document.name))
        .map(({ id, name, metadata }) => ({
          id,
          name,
          links: parseWikilinks(typeof metadata['raw_content'] === 'string' ? metadata['raw_content'] : ''),
        }));
    },
  };
}
