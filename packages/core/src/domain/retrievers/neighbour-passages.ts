/**
 * Reads on around passages that a search found.
 *
 * A search compares passages one by one, and the sentence that completes an answer often is in the
 * next one, with none of the words of the question. The scope is the same as in the search: the
 * workspace, the collection and the filter of the caller, which may be what keeps a passage private.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import { bindCollection } from './_internal/collection-scope.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter } from './filter-composer.js';
import { mapKeywordRow, type RawKeywordRow } from './keyword-retriever.js';
import { RetrieverError } from './types.js';

/** How many passages to read before each one, and after it. */
export const NEIGHBOURS = 3;

export async function neighbourPassages(
  pool: Pool,
  around: readonly ScoredChunk[],
  scope: Pick<RetrieveParams, 'filter' | 'collection' | 'workspaceId'>,
): Promise<ScoredChunk[]> {
  if (around.length === 0) return [];
  const builder = new ParamBuilder();
  const documents = builder.bind(around.map((passage) => passage.document_id));
  const indexes = builder.bind(around.map((passage) => passage.index));
  const conditions = [`NOT EXISTS (SELECT 1 FROM near f WHERE f.document_id = c.document_id AND f.index = c.index)`];
  const filter = composeFilter(scope.filter, builder);
  if (filter.where !== '') conditions.push(filter.where);
  const collection = bindCollection(builder, scope.collection);
  if (collection !== undefined) conditions.push(`c.collection_id = ${collection}`);
  if (scope.workspaceId !== undefined) conditions.push(`c.workspace_id = ${builder.bind(scope.workspaceId)}`);

  try {
    const result = await pool.query<RawKeywordRow>(
      `WITH near AS (SELECT * FROM unnest(${documents}::text[], ${indexes}::int[]) AS f(document_id, index))
       SELECT DISTINCT
         c.id, c.text, 0 AS score, c.index, c.metadata, c.content_type, c.media_track,
         c.document_id, d.name AS document_name, d.metadata AS document_metadata
       FROM near
       JOIN chunks c ON c.document_id = near.document_id
         AND c.index BETWEEN near.index - ${NEIGHBOURS} AND near.index + ${NEIGHBOURS}
       JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.document_id, c.index`,
      builder.getParams(),
    );
    return result.rows.map(mapKeywordRow);
  } catch (error) {
    if (error instanceof RetrieverError) throw error;
    throw new RetrieverError('reading around the found passages failed', error);
  }
}
