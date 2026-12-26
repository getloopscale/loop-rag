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
 *    from `looprag-core/retrievers` (YAGNI; zero external consumer).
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
          JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
        ${whereClause}
        ORDER BY e.vector <=> ${p.vecPh}::vector ASC, c.id ASC
        LIMIT ${p.limitPh}
      `;
}

/**
 * The same retrieval, ranked exactly inside the request's scope.
 *
 * The HNSW index returns the nearest rows of the whole table and the scope is applied to
 * what it returned, so a scope holding a small share of the table gets fewer rows than it
 * has, or none. Here the scope's rows are selected first, in a MATERIALIZED CTE the
 * planner cannot fold back into an ordered index scan, and every one of them is ranked.
 * The result is the true top-k of the scope, whatever else the table holds.
 *
 * It reads every embedding of the scope, so the caller uses it only below a bound
 * (`EXACT_SCOPE_MAX_CHUNKS` in vector-retriever.ts).
 */
export function buildScopedExactRetrieveSql(p: RetrieveSqlPlaceholders): string {
  const whereClause = composeWhere(p.wherePh, p.collPh, p.wsPh);
  return `
        WITH scoped AS MATERIALIZED (
          SELECT e.chunk_id, e.vector <=> ${p.vecPh}::vector AS distance
          FROM embeddings e
            JOIN chunks c ON c.id = e.chunk_id
            JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
          ${whereClause}
        ),
        nearest AS (
          SELECT chunk_id, distance
          FROM scoped
          ORDER BY distance ASC, chunk_id ASC
          LIMIT ${p.limitPh}
        )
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
          1 - n.distance AS score
        FROM nearest n
          JOIN chunks c ON c.id = n.chunk_id
          JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
        ORDER BY n.distance ASC, c.id ASC
      `;
}

export interface ScopeProbeSqlPlaceholders {
  collPh?: string | undefined;
  wsPh?: string | undefined;
  /** `$N` literal for the number of chunks at which the probe stops counting. */
  limitPh: string;
}

/**
 * Count the chunks of a scope, stopping at a limit: the caller only needs to know whether
 * the scope is small enough to rank exactly. The metadata filter is left out, so the
 * count is an upper bound and the probe stays on the chunks table and its indexes.
 */
export function buildScopeProbeSql(p: ScopeProbeSqlPlaceholders): string {
  const whereClause = composeWhere('', p.collPh, p.wsPh);
  return `
        SELECT count(*) AS scope_chunks
        FROM (
          SELECT 1
          FROM chunks c
          ${whereClause}
          LIMIT ${p.limitPh}
        ) bounded
      `;
}

function composeWhere(wherePh: string, collPh?: string, wsPh?: string): string {
  const parts: string[] = [];
  if (wherePh.length > 0) parts.push(wherePh);
  if (collPh !== undefined) parts.push(`c.collection_id = ${collPh}`);
  if (wsPh !== undefined) parts.push(`c.workspace_id = ${wsPh}`);
  return parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '';
}
