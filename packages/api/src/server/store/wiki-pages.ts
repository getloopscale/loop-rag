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
        `SELECT id, name,
                CASE WHEN metadata->>'raw_content' ~* '\\[\\[|\\.md' THEN metadata->>'raw_content' ELSE '' END AS content
           FROM documents
          WHERE workspace_id = $1 AND collection_id = $2 AND source_type = 'wiki' AND status <> 'deleting'
          ORDER BY name, id`,
        [workspaceId, collectionId],
      );
      return rows.filter((page) => !isFolderMarker(page.name));
    },
  };
}
