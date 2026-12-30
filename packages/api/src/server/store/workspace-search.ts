/**
 * Finds documents of a workspace by name and by the words of their text, over every collection.
 * A passage has to have every word, in English, Portuguese or Spanish (migration 0032).
 * It calls no model, so it can run while a person types.
 */
import type { Pool } from 'pg';

import { VERIFICATION_STATE_SQL, type VerificationState } from './document-verification.js';

export interface FoundDocument {
  readonly id: string;
  readonly name: string;
  readonly collection_id: string;
  readonly source_type: string;
  readonly verification: VerificationState;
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
 * while a person types. The first passages of every document go before the next ones of any.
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
        `SELECT d.id, d.name, d.collection_id, d.source_type, ${VERIFICATION_STATE_SQL} AS verification, NULL AS passage
           FROM documents d
          WHERE d.workspace_id = $1 AND d.deleted_at IS NULL AND d.name ILIKE ALL ($2::text[]) AND ${NOT_A_FOLDER_MARKER}
          ORDER BY length(d.name), d.name, d.id
          LIMIT $3`,
        [workspaceId, words.map(containing), limit + 1],
      );
      const written = await pool.query<FoundDocument>(
        `WITH asked AS MATERIALIZED (
           SELECT looprag_search_query($2, true) AS query
         ), matched AS (
           SELECT c.id, row_number() OVER (PARTITION BY c.document_id ORDER BY c.index) AS place
             FROM asked CROSS JOIN LATERAL looprag_passages_with(asked.query, $1) AS found
             JOIN chunks c ON c.id = found.id
            WHERE c.workspace_id = $1
              AND NOT c.document_id = ANY ($3::text[])
              AND NOT EXISTS (SELECT 1 FROM documents t WHERE t.id = c.document_id AND t.deleted_at IS NOT NULL)
            ORDER BY place
            LIMIT ${MAX_COMPARED}
         ), best AS (
           SELECT DISTINCT ON (c.document_id) c.document_id, c.id, c.text,
                  ts_rank(c.text_search, (SELECT query FROM asked)) AS score
             FROM matched JOIN chunks c ON c.id = matched.id
            WHERE c.workspace_id = $1
            ORDER BY c.document_id, score DESC, c.index
         )
         SELECT d.id, d.name, d.collection_id, d.source_type, ${VERIFICATION_STATE_SQL} AS verification,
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
