/**
 * Vector retriever — cosine `<=>` over the R0.2 HNSW index with
 * PRE-FILTER metadata composition (ADR D2). Single SQL pass:
 *
 *   SELECT ... 1 - (e.vector <=> $1::vector) AS score
 *   FROM embeddings e
 *     JOIN chunks c ON c.id = e.chunk_id
 *     JOIN documents d ON d.id = c.document_id
 *   [WHERE composed filter]
 *   ORDER BY e.vector <=> $1::vector ASC, c.id ASC   -- EC-10 tie-breaker
 *   LIMIT $N
 *
 * Per plan r1-4-retrievers v1.1:
 *  - EC-3: dimension guard before SQL — embedder output must match
 *    EMBEDDINGS_DIM (1536; R0.2 schema width).
 *  - EC-4: throws on rerank=true / max_chunks_per_document set /
 *    recency_bias=true / strategy != 'vector' (NOT IMPLEMENTED;
 *    deferred to R2.1 / R2.2).
 *  - EC-6: ScoredChunkSchema.safeParse + wrap ZodError in RetrieverError
 *    so callers receive typed domain errors (Inquebrável Rule 8).
 *  - EC-10: ORDER BY ... ASC, c.id ASC for deterministic tie-breaking.
 */

import { toSql as pgvectorToSql } from 'pgvector';

import type { RetrieveParams } from '../core/retrieval/retrieve-params.js';
import type { ScoredChunk } from '../core/chunk/scored-chunk.js';
import { ScoredChunkSchema } from '../core/chunk/scored-chunk.js';

import { composeFilter } from './_internal/filter-composer.js';
import { RetrieverError } from './types.js';
import type { Retriever, VectorRetrieverOptions } from './types.js';

/** R0.2 schema vector width. EC-3 absorbed: embedder output dimensions
 * MUST equal this value or the factory throws RetrieverError before
 * issuing SQL (avoids raw pg `expected 1536 dimensions, not N` leak). */
export const EMBEDDINGS_DIM = 1536;

interface RawRetrievalRow {
  id: string;
  text: string;
  index: number;
  metadata: unknown;
  document_id: string;
  document_name: string;
  document_metadata: unknown;
  score: string | number;
}

/** Build a `Retriever` that runs PRE-FILTER cosine retrieval over an
 * R0.2 pgvector schema. Caller owns the `pg.Pool` lifecycle and supplies
 * the `Embedder` used for query embedding (DI per ADR D1 + Inquebrável
 * Rule 13.5 DIP). */
export function createVectorRetriever(opts: VectorRetrieverOptions): Retriever {
  const { pool, embedder } = opts;

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      // EC-4 — fail-fast on NOT IMPLEMENTED knobs (mirror semantics).
      if (params.strategy !== 'vector') {
        throw new RetrieverError('strategy not implemented', null, {
          strategy: params.strategy,
          supported: ['vector'],
          defer_to: 'R2.1',
        });
      }
      if (params.rerank === true) {
        throw new RetrieverError('rerank not implemented', null, {
          feature: 'rerank',
          supported: false,
          defer_to: 'R2.2',
        });
      }
      if (params.max_chunks_per_document !== undefined) {
        throw new RetrieverError('max_chunks_per_document not implemented', null, {
          feature: 'max_chunks_per_document',
          supported: false,
          defer_to: 'R2.2',
        });
      }
      if (params.recency_bias === true) {
        throw new RetrieverError('recency_bias not implemented', null, {
          feature: 'recency_bias',
          supported: false,
        });
      }

      // Empty top_k short-circuit (R0.1 EC-19 — top_k=0 allowed).
      if (params.top_k === 0) return [];

      // Embed query + EC-3 dimension guard.
      const vec = await embedder.embed(params.query);
      if (vec.length !== EMBEDDINGS_DIM) {
        throw new RetrieverError(
          'embedder dimensions do not match schema',
          null,
          { expected: EMBEDDINGS_DIM, actual: vec.length },
        );
      }

      // SQL composition. $1 = vector. Filter starts at $2; collection
      // scope (if any) consumes the next slot; LIMIT consumes the last.
      const filterRes = composeFilter(params.filter, 2);
      const sqlParams: unknown[] = [pgvectorToSql(vec) as string, ...filterRes.params];

      const whereParts: string[] = [];
      if (filterRes.where.length > 0) whereParts.push(filterRes.where);
      if (params.collection !== undefined) {
        const collParam = sqlParams.length + 1;
        sqlParams.push(params.collection);
        whereParts.push(`c.collection_id = $${collParam}`);
      }
      const whereClause =
        whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

      const limitParam = sqlParams.length + 1;
      sqlParams.push(params.top_k);

      const sql = `
        SELECT
          c.id,
          c.text,
          c.index,
          c.metadata,
          c.document_id,
          d.name AS document_name,
          d.metadata AS document_metadata,
          1 - (e.vector <=> $1::vector) AS score
        FROM embeddings e
          JOIN chunks c ON c.id = e.chunk_id
          JOIN documents d ON d.id = c.document_id
        ${whereClause}
        ORDER BY e.vector <=> $1::vector ASC, c.id ASC
        LIMIT $${limitParam}
      `;

      const result = await pool.query<RawRetrievalRow>(sql, sqlParams);
      return result.rows.map((row) => mapRow(row));
    },
  };
}

function mapRow(row: RawRetrievalRow): ScoredChunk {
  const score =
    typeof row.score === 'string' ? Number.parseFloat(row.score) : row.score;
  const candidate = {
    id: row.id,
    text: row.text,
    score,
    index: row.index,
    metadata: row.metadata ?? {},
    document_id: row.document_id,
    document_name: row.document_name,
    document_metadata: row.document_metadata ?? {},
    links: {},
  };
  const parsed = ScoredChunkSchema.safeParse(candidate);
  if (!parsed.success) {
    // EC-6 absorbed: wrap ZodError in RetrieverError so callers receive
    // a typed domain error rather than raw Zod issue arrays.
    throw new RetrieverError(
      'row failed ScoredChunkSchema validation',
      parsed.error,
      { row_id: row.id },
    );
  }
  return parsed.data;
}
