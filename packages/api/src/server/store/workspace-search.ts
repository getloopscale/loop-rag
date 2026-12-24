/**
 * Finds documents of a workspace by name and by the words of their text, over every collection.
 * It calls no model, so it can run while a person types.
 */
import type { Pool } from 'pg';

export interface FoundDocument {
  readonly id: string;
  readonly name: string;
  readonly collection_id: string;
  readonly source_type: string;
  /** The passage that has the words. Null when the name has them. */
  readonly passage: { readonly id: string; readonly text: string } | null;
}

export interface WorkspaceSearch {
  search(
    workspaceId: string,
    query: string,
    limit: number,
  ): Promise<{ items: FoundDocument[]; has_more: boolean }>;
}

/** The page the console writes to keep an empty folder. It is not something to open. */
const NOT_A_FOLDER_MARKER = String.raw`NOT (d.source_type = 'wiki' AND d.name ~ '(^|/)\.keep$')`;

/**
 * Passages compared for each search. Words that most of a workspace has match too many to compare all
 * while a person types, so the best is chosen among this many.
 */
const MAX_COMPARED = 2_000;

/** `%`, `_` and `\` are typed as they are, and are not patterns. */
const containing = (word: string): string => `%${word.replace(/[\\%_]/g, String.raw`\$&`)}%`;

export function createWorkspaceSearch(pool: Pick<Pool, 'query'>): WorkspaceSearch {
  return {
    async search(workspaceId, query, limit) {
      const words = query.split(/\s+/).filter((word) => word !== '');
      // One more than asked for tells whether there are others.
      const named = await pool.query<FoundDocument>(
        `SELECT d.id, d.name, d.collection_id, d.source_type, NULL AS passage
           FROM documents d
          WHERE d.workspace_id = $1 AND d.name ILIKE ALL ($2::text[]) AND ${NOT_A_FOLDER_MARKER}
          ORDER BY length(d.name), d.name, d.id
          LIMIT $3`,
        [workspaceId, words.map(containing), limit + 1],
      );
      const written = await pool.query<FoundDocument>(
        `WITH matched AS MATERIALIZED (
           SELECT c.document_id, c.id, c.text, c.index, c.text_search, q
             FROM chunks c, websearch_to_tsquery('english', $2) q
            WHERE c.workspace_id = $1 AND c.text_search @@ q AND NOT c.document_id = ANY ($3::text[])
            LIMIT ${MAX_COMPARED}
         ), best AS (
           SELECT DISTINCT ON (document_id) document_id, id, text, ts_rank(text_search, q) AS score
             FROM matched
            ORDER BY document_id, score DESC, index
         )
         SELECT d.id, d.name, d.collection_id, d.source_type,
                json_build_object('id', best.id, 'text', best.text) AS passage
           FROM best JOIN documents d ON d.id = best.document_id
          WHERE d.workspace_id = $1 AND ${NOT_A_FOLDER_MARKER}
          ORDER BY best.score DESC, d.id
          LIMIT $4`,
        [workspaceId, query, named.rows.map((row) => row.id), limit + 1],
      );
      const found = [...named.rows, ...written.rows];
      return { items: found.slice(0, limit), has_more: found.length > limit };
    },
  };
}
