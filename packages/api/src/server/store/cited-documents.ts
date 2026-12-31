/**
 * What a citation says of its document, read when the answer goes out: a cached answer gets it anew (#373).
 * The cited version stays in the history of a page, where the next save could have taken its place (#363).
 */
import type { Citation } from 'looprag-contract/answer';
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';

import { VERIFICATION_STATE_SQL, type VerificationState } from './document-verification.js';
import { findSamePassages } from './same-passage.js';

export type DescribeCitations = (workspaceId: string, citations: readonly Citation[]) => Promise<Citation[]>;

export function createCitationReader(pool: Pick<Pool, 'query'>, logger: Logger): DescribeCitations {
  return async (workspaceId, citations) => {
    if (citations.length === 0) return [];
    try {
      const { rows } = await pool.query<{ id: string; verification: VerificationState; versions: number[] }>(
        `WITH cited AS (SELECT DISTINCT * FROM unnest($2::text[], $3::int[]) AS c(document_id, version)),
              kept AS (
                UPDATE document_contents t SET editing_since = NULL FROM cited c
                 WHERE t.workspace_id = $1 AND t.document_id = c.document_id AND t.version = c.version
                   AND t.editing_since IS NOT NULL)
         SELECT d.id, ${VERIFICATION_STATE_SQL} AS verification,
                ARRAY(SELECT t.version FROM document_contents t JOIN cited c ON c.document_id = t.document_id AND c.version = t.version
                       WHERE t.workspace_id = $1 AND t.document_id = d.id) AS versions
           FROM documents d WHERE d.workspace_id = $1 AND d.id = ANY ($2)`,
        [workspaceId, citations.map((citation) => citation.document_id), citations.map((citation) => citation.version ?? 0)],
      );
      const elsewhere = await findSamePassages(pool, workspaceId, citations.map((citation) => citation.chunk_id));
      const documents = new Map(rows.map((row) => [row.id, row]));
      return citations.map((citation) => {
        const document = documents.get(citation.document_id);
        const { version, span, ...rest } = citation;
        // A place in a text that is gone would open the wrong passage. The quote stays.
        const stored = version !== undefined && document?.versions.includes(version) === true;
        return {
          ...rest,
          ...(stored ? { version, ...(span === undefined ? {} : { span }) } : {}),
          ...(document === undefined ? {} : { verification: document.verification }),
          ...(elsewhere.has(citation.chunk_id) ? { also_in: elsewhere.get(citation.chunk_id) } : {}),
        };
      });
    } catch (error) {
      // The answer is written, and paid for. It goes out without this.
      logger.warn({ workspace_id: workspaceId, error_name: error instanceof Error ? error.name : typeof error }, 'citations.not_described');
      return [...citations];
    }
  };
}
