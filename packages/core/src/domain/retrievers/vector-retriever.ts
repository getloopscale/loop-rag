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

import { DEFAULT_EMBEDDING_DIM } from '../../contract/_shared/index.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import { ScoredChunkSchema } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';

import { buildRetrieveSql } from './_internal/build-retrieve-sql.js';
import { capChunksPerDocument } from './_internal/cap-per-document.js';
import { applyRecencyBias } from './_internal/recency-bias.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter } from './filter-composer.js';
import { RetrieverError } from './types.js';
import type { Retriever, VectorRetrieverOptions } from './types.js';

/** R0.2 schema vector width. EC-3 absorbed: embedder output dimensions
 * MUST equal this value or the factory throws RetrieverError before
 * issuing SQL (avoids raw pg `expected 1536 dimensions, not N` leak). */
export const EMBEDDINGS_DIM = DEFAULT_EMBEDDING_DIM;

/**
 * M10 (ADR D1) — default recency decay. ~7-day half-life: the recency term
 * `(1 - decay) ** hoursSinceIngestion` halves roughly every 168h. Overridable
 * per-retriever via `VectorRetrieverOptions.recencyDecay` (set from
 * `LOOPKNOWLEDGE_RECENCY_DECAY` at the composition root).
 */
export const RECENCY_DECAY_DEFAULT = 0.004;

interface RawRetrievalRow {
  id: string;
  text: string;
  index: number;
  metadata: unknown;
  document_id: string;
  created_at: Date | string;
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
  // M10 (ADR D1): injectable clock + decay for recency_bias (defaults keep
  // production behaviour; tests inject a fixed clock).
  const now = opts.now ?? Date.now;
  const recencyDecay = opts.recencyDecay ?? RECENCY_DECAY_DEFAULT;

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
      // M10 (T1.2 / T2.3): `max_chunks_per_document` + `recency_bias` are now
      // implemented as post-retrieval transforms below (previously fail-fast
      // deferred to R2.2). See `_internal/{cap-per-document,recency-bias}.ts`.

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

      // R1.4.x.1 T2.1 (ADR D1): single shared ParamBuilder owns placeholder
      // numbering for the WHOLE SQL — composer binds directly on this builder
      // (no replay loop, no double-builder). Eliminates F-3/F-10/M-1 from
      // /review r1-4-x-retrievers-hardening.
      const builder = new ParamBuilder();
      const vecPh = builder.bind(pgvectorToSql(vec) as string); // $1
      const filterRes = composeFilter(params.filter, builder);   // $2, $3, ...

      // R1.4.x.2 T1.1 (ADR D1 / F-2 absorbed): SQL template is now produced
      // by `buildRetrieveSql()` so the F-9 HNSW integration test can build
      // the EXACT same string and EXPLAIN it under `SET LOCAL`. Single
      // source of truth — drift impossible.
      const collPh =
        params.collection !== undefined ? builder.bind(params.collection) : undefined;
      // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
      const wsPh =
        params.workspaceId !== undefined ? builder.bind(params.workspaceId) : undefined;
      const limitPh = builder.bind(params.top_k);
      const sql = buildRetrieveSql({
        vecPh,
        wherePh: filterRes.where,
        collPh,
        wsPh,
        limitPh,
      });

      const result = await pool.query<RawRetrievalRow>(sql, builder.getParams());

      // M10 — post-retrieval transforms over the retrieved candidate set
      // (llama-index node-postprocessor semantics: re-weight/reduce, never
      // re-query). Order (ADR D1/D2 + edge-case EC-4): recency → map → cap.
      // When both knobs are OFF this is byte-identical to today.
      let rows = result.rows.map((row) => ({
        ...row,
        score:
          typeof row.score === 'string' ? Number.parseFloat(row.score) : row.score,
      }));
      if (Boolean(params.recency_bias)) {
        // Additive recency: keyed on chunks.created_at; injected clock; no
        // mutate-on-read. `recency_bias=false` never reaches here (byte-identical).
        rows = applyRecencyBias(rows, now(), recencyDecay);
      }
      let chunks = rows.map((row) => mapRow(row));
      if (params.max_chunks_per_document != null) {
        chunks = capChunksPerDocument(chunks, params.max_chunks_per_document);
      }
      return chunks;
    },
  };
}

/** M10 (ADR D3) — a chunk carries `text` today; multimodal (M13/M14) will write
 * `metadata.content_type`. Read it when present + a string, else default `text`. */
function extractContentType(metadata: unknown): string {
  if (metadata !== null && typeof metadata === 'object') {
    const ct = (metadata as Record<string, unknown>)['content_type'];
    if (typeof ct === 'string' && ct.length > 0) return ct;
  }
  return 'text';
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
    content_type: extractContentType(row.metadata),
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
