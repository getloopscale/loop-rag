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

import type { ScoredChunk } from '../core/chunk/scored-chunk.js';
import { ScoredChunkSchema } from '../core/chunk/scored-chunk.js';
import type { RetrieveParams } from '../core/retrieval/retrieve-params.js';

import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter } from './filter-composer.js';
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
      // R1.4.x T2.2 (ADR D4): Boolean(...) honors caller intent even when a
      // caller bypasses Zod and supplies truthy non-bool values (e.g., 1).
      if (Boolean(params.rerank)) {
        throw new RetrieverError('rerank not implemented', null, {
          feature: 'rerank',
          supported: false,
          defer_to: 'R2.2',
        });
      }
      // R1.4.x T2.2 (EC-5): `!= null` catches BOTH `undefined` and `null`.
      // Strict `!== undefined` would let a caller bypass Zod with `null`
      // and slip past this presence-guard silently.
      if (params.max_chunks_per_document != null) {
        throw new RetrieverError('max_chunks_per_document not implemented', null, {
          feature: 'max_chunks_per_document',
          supported: false,
          defer_to: 'R2.2',
        });
      }
      // R1.4.x T2.2 (ADR D4): Boolean(...) — same rationale as rerank above.
      if (Boolean(params.recency_bias)) {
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

      // R1.4.x T2.1 (ADR D3): single ParamBuilder owns placeholder numbering
      // for the whole SQL — no more `sqlParams.length + 1` arithmetic.
      const builder = new ParamBuilder();
      const vecPh = builder.bind(pgvectorToSql(vec) as string); // $1
      // composeFilter consumes the SAME conceptual sequence — pass paramOffset
      // = next available slot so the inner builder's placeholders chain on.
      const filterRes = composeFilter(params.filter, builder.peekNext());
      // Replay filter params into the master builder to keep the single
      // source of truth (preserves param ordering and prevents drift).
      for (const p of filterRes.params) builder.bind(p);

      const whereParts: string[] = [];
      if (filterRes.where.length > 0) whereParts.push(filterRes.where);
      if (params.collection !== undefined) {
        const collPh = builder.bind(params.collection);
        whereParts.push(`c.collection_id = ${collPh}`);
      }
      const whereClause =
        whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

      const limitPh = builder.bind(params.top_k);

      const sql = `
        SELECT
          c.id,
          c.text,
          c.index,
          c.metadata,
          c.document_id,
          d.name AS document_name,
          d.metadata AS document_metadata,
          1 - (e.vector <=> ${vecPh}::vector) AS score
        FROM embeddings e
          JOIN chunks c ON c.id = e.chunk_id
          JOIN documents d ON d.id = c.document_id
        ${whereClause}
        ORDER BY e.vector <=> ${vecPh}::vector ASC, c.id ASC
        LIMIT ${limitPh}
      `;

      const result = await pool.query<RawRetrievalRow>(sql, builder.getParams());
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
