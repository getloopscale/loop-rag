/** The pages of a wiki with the text their links are read from. */
import { isFolderMarker, type LinkedPage } from 'looprag-core/pipeline';
import type { Pool } from 'pg';

export interface WikiPagesReader {
  /** Every page of a collection, by name. The page that keeps an empty folder is left out. */
  list(workspaceId: string, collectionId: string): Promise<LinkedPage[]>;
}

export function createWikiPagesReader(pool: Pick<Pool, 'query'>): WikiPagesReader {
  return {
    async list(workspaceId, collectionId) {
      // A text with neither mark has no link to a page, so it does not leave the database.
      const { rows } = await pool.query<LinkedPage>(
        `SELECT id, name, CASE WHEN content ~* '\\[\\[|\\.md' THEN content ELSE '' END AS content
           FROM (
             SELECT d.id, d.name, coalesce(t.content, d.metadata->>'raw_content') AS content
               FROM documents d
               LEFT JOIN document_contents t
                 ON t.workspace_id = d.workspace_id AND t.document_id = d.id AND t.version = d.version
              WHERE d.workspace_id = $1 AND d.collection_id = $2 AND d.source_type = 'wiki' AND d.status <> 'deleting'
                AND d.deleted_at IS NULL
           ) pages
          ORDER BY name, id`,
        [workspaceId, collectionId],
      );
      return rows.filter((page) => !isFolderMarker(page.name));
    },
  };
}
