/**
 * The SQL of the vector search. The caller binds the values and passes their `$N` here.
 *
 * `passage_vectors` is partitioned by workspace, so a request that names one reads one partition.
 */

export interface RetrieveSqlPlaceholders {
  /** `$N` of the vector of the question. */
  vecPh: string;
  /** The metadata filter, on `c` and `d`, already bound. Empty when there is none. */
  wherePh: string;
  collPh?: string | undefined;
  wsPh?: string | undefined;
  limitPh: string;
}

/**
 * Ranks every passage of the scope, so the result is the true top-k of the scope whatever else the
 * table holds. It reads all their vectors, so the caller uses it only below a bound.
 */
export function buildExactRetrieveSql(p: RetrieveSqlPlaceholders): string {
  return `
        WITH nearest AS (
          ${rankOneByOne(p)}
        )
        ${passagesOf('nearest')}
      `;
}

/**
 * The same for a large scope. The vector index has the rows with `in_index`, and the ones stored
 * since the last time the worker added rows to it are ranked one by one.
 */
export function buildIndexedRetrieveSql(p: RetrieveSqlPlaceholders): string {
  return `
        WITH from_index AS MATERIALIZED (
          SELECT v.chunk_id, v.vector <=> ${p.vecPh}::halfvec(1536) AS distance
          ${rowsOf(p, 'v.in_index')}
          ORDER BY v.vector <=> ${p.vecPh}::halfvec(1536)
          LIMIT ${p.limitPh}
        ),
        not_in_index AS MATERIALIZED (
          ${rankOneByOne(p, 'NOT v.in_index')}
        ),
        nearest AS (
          SELECT chunk_id, distance FROM from_index
          UNION ALL
          SELECT chunk_id, distance FROM not_in_index
          ORDER BY distance ASC, chunk_id ASC
          LIMIT ${p.limitPh}
        )
        ${passagesOf('nearest')}
      `;
}

export interface ScopeProbeSqlPlaceholders {
  collPh?: string | undefined;
  wsPh?: string | undefined;
  /** `$N` of the number of passages at which the probe stops counting. */
  limitPh: string;
}

/**
 * Counts the passages of a scope, stopping at a limit. The metadata filter is left out, so the
 * count is an upper bound and the probe stays on one index.
 */
export function buildScopeProbeSql(p: ScopeProbeSqlPlaceholders): string {
  return `
        SELECT count(*) AS scope_chunks
        FROM (
          SELECT 1
          FROM passage_vectors v
          ${where(scopeOf(p))}
          LIMIT ${p.limitPh}
        ) bounded
      `;
}

function rankOneByOne(p: RetrieveSqlPlaceholders, extra?: string): string {
  return `SELECT v.chunk_id, v.vector <=> ${p.vecPh}::halfvec(1536) AS distance
          ${rowsOf(p, extra)}
          ORDER BY distance ASC, v.chunk_id ASC
          LIMIT ${p.limitPh}`;
}

/** The vectors of the scope, without the ones of documents in the trash. */
function rowsOf(p: RetrieveSqlPlaceholders, extra?: string): string {
  const filtered = p.wherePh !== '';
  return `FROM passage_vectors v
            JOIN documents d ON d.id = v.document_id AND d.deleted_at IS NULL
            ${filtered ? 'JOIN chunks c ON c.workspace_id = v.workspace_id AND c.id = v.chunk_id' : ''}
          ${where([...(filtered ? [p.wherePh] : []), ...scopeOf(p), ...(extra === undefined ? [] : [extra])])}`;
}

function passagesOf(nearest: string): string {
  return `SELECT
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
        FROM ${nearest} n
          JOIN chunks c ON c.id = n.chunk_id
          JOIN documents d ON d.id = c.document_id
        ORDER BY n.distance ASC, c.id ASC`;
}

function scopeOf({ collPh, wsPh }: Pick<RetrieveSqlPlaceholders, 'collPh' | 'wsPh'>): string[] {
  return [
    ...(collPh === undefined ? [] : [`v.collection_id = ${collPh}`]),
    ...(wsPh === undefined ? [] : [`v.workspace_id = ${wsPh}`]),
  ];
}

const where = (conditions: readonly string[]): string =>
  conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
