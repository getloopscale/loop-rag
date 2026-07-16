/**
 * SQL template builder for the vector retriever — pure string function
 * shared between production code (`vector-retriever.ts`) and the F-9
 * HNSW integration test.
 *
 * Per plan r1-4-x-2-hnsw-test-hardening v1.1 ADR D1 + EC-1:
 *
 *  - F-2 absorbed: production and test now derive the EXACT same SQL
 *    template from this single source. Any future drift in production
 *    would diverge from the helper output and be caught by the
 *    byte-equivalence unit test
 *    (`buildRetrieveSql_output_matches_vector_retriever_emitted_sql`).
 *
 *  - Helper is `_internal/` per architecture convention — NOT exported
 *    from `@usetheo/rag/retrievers` (YAGNI; zero external consumer).
 *    Promotable to public when R2.1 hybrid retriever needs it.
 *
 *  - Placeholders are caller-owned. The caller threads a `ParamBuilder`
 *    upstream, binds values, and passes the resulting `$N` literal
 *    strings here. This function does NOT call `builder.bind()`.
 */

export interface RetrieveSqlPlaceholders {
  /** `$N` literal for the query vector parameter. */
  vecPh: string;
  /** Composed WHERE-clause body (already-bound placeholders). Empty
   * string means no metadata filter. */
  wherePh: string;
  /** Optional `$N` literal for the collection_id filter predicate.
   * Undefined means no collection filter. */
  collPh?: string | undefined;
  /** issue #61 — optional `$N` literal for the workspace_id tenant-isolation
   * predicate (2nd layer). Undefined means no workspace filter (raw single-tenant). */
  wsPh?: string | undefined;
  /** `$N` literal for the LIMIT parameter. */
  limitPh: string;
}

/** Build the cosine retrieval SQL template. Mirrors production exactly
 * (vector-retriever.ts lines 127-143 pre-R1.4.x.2). */
export function buildRetrieveSql(p: RetrieveSqlPlaceholders): string {
  const whereClause = composeWhere(p.wherePh, p.collPh, p.wsPh);
  return `
        SELECT
          c.id,
          c.text,
          c.index,
          c.metadata,
          c.content_type,
          c.media_track,
          c.document_id,
          c.created_at,
          d.name AS document_name,
          d.metadata AS document_metadata,
          1 - (e.vector <=> ${p.vecPh}::vector) AS score
        FROM embeddings e
          JOIN chunks c ON c.id = e.chunk_id
          JOIN documents d ON d.id = c.document_id
        ${whereClause}
        ORDER BY e.vector <=> ${p.vecPh}::vector ASC, c.id ASC
        LIMIT ${p.limitPh}
      `;
}

function composeWhere(wherePh: string, collPh?: string, wsPh?: string): string {
  const parts: string[] = [];
  if (wherePh.length > 0) parts.push(wherePh);
  if (collPh !== undefined) parts.push(`c.collection_id = ${collPh}`);
  if (wsPh !== undefined) parts.push(`c.workspace_id = ${wsPh}`);
  return parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '';
}
