/** What a citation says of its document, read when the answer goes out: a cached answer gets it anew (#373). */
import type { Citation } from 'looprag-contract/answer';
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';

import { VERIFICATION_STATE_SQL, type VerificationState } from './document-verification.js';

export type DescribeCitations = (workspaceId: string, citations: readonly Citation[]) => Promise<Citation[]>;

export function createCitationReader(pool: Pick<Pool, 'query'>, logger: Logger): DescribeCitations {
  return async (workspaceId, citations) => {
    if (citations.length === 0) return [];
    try {
      const { rows } = await pool.query<{ id: string; verification: VerificationState }>(
        `SELECT d.id, ${VERIFICATION_STATE_SQL} AS verification FROM documents d WHERE d.workspace_id = $1 AND d.id = ANY ($2)`,
        [workspaceId, [...new Set(citations.map((citation) => citation.document_id))]],
      );
      const states = new Map(rows.map((row) => [row.id, row.verification]));
      return citations.map((citation) => {
        const verification = states.get(citation.document_id);
        return verification === undefined ? citation : { ...citation, verification };
      });
    } catch (error) {
      // The answer is written, and paid for. It goes out without this.
      logger.warn({ workspace_id: workspaceId, error_name: error instanceof Error ? error.name : typeof error }, 'citations.not_described');
      return [...citations];
    }
  };
}
