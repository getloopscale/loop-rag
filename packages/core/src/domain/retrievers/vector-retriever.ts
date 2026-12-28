/**
 * Vector retriever: cosine `<=>` over `passage_vectors`, with the metadata filter applied before the
 * ranking. A scope of up to `EXACT_SCOPE_MAX_CHUNKS` passages is ranked whole, and a larger one goes
 * through the HNSW index.
 *
 * Per plan r1-4-retrievers v1.1:
 *  - EC-3: dimension guard before SQL — embedder output must match
 *    EMBEDDINGS_DIM (1536; R0.2 schema width).
 *  - EC-4: throws on rerank=true / max_chunks_per_document set /
 *    recency_bias=true / strategy != 'vector' (NOT IMPLEMENTED;
 *    deferred to R2.1 / R2.2).
 *  - EC-6: ScoredChunkSchema.safeParse + wrap ZodError in RetrieverError
 *    so callers receive typed domain errors (Unbreakable Rule 8).
 *  - EC-10: ORDER BY ... ASC, c.id ASC for deterministic tie-breaking.
 */


import { DEFAULT_EMBEDDING_DIM } from 'looprag-contract/_shared';
import type { ScoredChunk } from 'looprag-contract/chunk';
import { ScoredChunkSchema } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import { toSql as pgvectorToSql } from 'pgvector';

import {
  buildExactRetrieveSql,
  buildIndexedRetrieveSql,
  buildScopeProbeSql,
} from './_internal/build-retrieve-sql.js';
import { capChunksPerDocument } from './_internal/cap-per-document.js';
import { extractContentType } from './_internal/content-type.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { applyRecencyBias } from './_internal/recency-bias.js';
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
 * `LOOPRAG_RECENCY_DECAY` at the composition root).
 */
export const RECENCY_DECAY_DEFAULT = 0.004;

/**
 * M10 (ADR D1/D2) — candidate-pool over-fetch. When `recency_bias` or
 * `max_chunks_per_document` is active, fetch `top_k * FANOUT` (bounded by
 * `POOL_MAX`) candidates so the recency re-weight + per-doc cap operate on a
 * pool WIDER than `top_k` before the final truncation — otherwise recency could
 * only reorder within the cosine-top_k winners and the cap could only shrink the
 * result. When both knobs are OFF, the SQL LIMIT stays exactly `top_k`.
 */
export const RETRIEVAL_POOL_FANOUT = 5;
export const RETRIEVAL_POOL_MAX = 200;

/**
 * The largest scope, in passages, that is ranked whole instead of through the HNSW index.
 *
 * Below it a request gets the true top-k of its scope. The ranking reads every vector of the scope,
 * at about 1 ms for each 1,000 passages in memory (PostgreSQL 19, pgvector 0.8.7, measured
 * 2026-12-26 on 10,000), so this bound costs about 50 ms.
 */
export const EXACT_SCOPE_MAX_CHUNKS = 50_000;

/**
 * How far the HNSW index looks. `ef_search` is the size of its list of candidates: a longer one finds
 * more of the true top-k. The iterative scan goes on when the scope left too few of them.
 */
const INDEX_SCAN_SETTINGS = `SELECT set_config('hnsw.ef_search', '200', true),
  set_config('hnsw.iterative_scan', 'strict_order', true)`;

interface RawRetrievalRow {
  id: string;
  text: string;
  index: number;
  metadata: unknown;
  content_type: string | null;
  media_track: string | null;
  document_id: string;
  created_at: Date | string;
  document_name: string;
  document_metadata: unknown;
  score: string | number;
}

/** Build a `Retriever` that runs PRE-FILTER cosine retrieval over an
 * R0.2 pgvector schema. Caller owns the `pg.Pool` lifecycle and supplies
 * the `Embedder` used for query embedding (DI per ADR D1 + Unbreakable
 * Rule 13.5 DIP). */
export function createVectorRetriever(opts: VectorRetrieverOptions): Retriever {
  const { pool, embedder } = opts;
  // M10 (ADR D1): injectable clock + decay for recency_bias (defaults keep
  // production behaviour; tests inject a fixed clock).
  const now = opts.now ?? Date.now;
  const recencyDecay = opts.recencyDecay ?? RECENCY_DECAY_DEFAULT;
  const exactScopeMax = opts.exactScopeMax ?? EXACT_SCOPE_MAX_CHUNKS;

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

      const collPh =
        params.collection !== undefined ? builder.bind(params.collection) : undefined;
      // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
      const wsPh =
        params.workspaceId !== undefined ? builder.bind(params.workspaceId) : undefined;
      // M10 (ADR D1/D2, /review ARCH-M10-01) — OVER-FETCH so recency + cap run
      // BEFORE top_k truncation, honoring the plan's order (recency changes which
      // chunks are "top"; cap keeps a full diverse top_k). When BOTH knobs are OFF
      // the SQL LIMIT stays exactly top_k → byte-identical to today.
      const recencyOn = Boolean(params.recency_bias);
      const capOn = params.max_chunks_per_document != null;
      const fetchLimit =
        recencyOn || capOn
          ? Math.min(params.top_k * RETRIEVAL_POOL_FANOUT, RETRIEVAL_POOL_MAX)
          : params.top_k;
      const limitPh = builder.bind(fetchLimit);
      const placeholders = { vecPh, wherePh: filterRes.where, collPh, wsPh, limitPh };
      const scopeIsSmall = await scopeFitsExactRanking(pool, exactScopeMax, params.collection, params.workspaceId);
      const result = scopeIsSmall
        ? await pool.query<RawRetrievalRow>(buildExactRetrieveSql(placeholders), builder.getParams())
        : await queryThroughIndex(pool, buildIndexedRetrieveSql(placeholders), builder.getParams());

      // Post-retrieval transforms over the over-fetched candidate pool.
      // Order (ADR D1/D2 + edge-case EC-4): recency → map → cap → truncate top_k.
      let rows = result.rows.map((row) => ({
        ...row,
        score:
          typeof row.score === 'string' ? Number.parseFloat(row.score) : row.score,
      }));
      if (recencyOn) {
        // Additive recency: keyed on chunks.created_at; injected clock; no
        // mutate-on-read. When OFF, the SQL already LIMIT-ed to top_k → identical.
        rows = applyRecencyBias(rows, now(), recencyDecay);
      }
      let chunks = rows.map((row) => mapRow(row));
      if (capOn) {
        chunks = capChunksPerDocument(chunks, params.max_chunks_per_document as number);
      }
      // Truncate the transformed pool back to the caller's top_k (no-op when the
      // pool was already exactly top_k, i.e. both knobs OFF).
      return recencyOn || capOn ? chunks.slice(0, params.top_k) : chunks;
    },
  };
}

/** The settings hold for one transaction, so that the next user of the connection does not get them. */
async function queryThroughIndex(
  pool: VectorRetrieverOptions['pool'],
  sql: string,
  params: unknown[],
): Promise<{ rows: RawRetrievalRow[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(INDEX_SCAN_SETTINGS);
    const result = await client.query<RawRetrievalRow>(sql, params);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Whether the request's scope holds few enough chunks to be ranked exactly. */
async function scopeFitsExactRanking(
  pool: VectorRetrieverOptions['pool'],
  exactScopeMax: number,
  collection: string | undefined,
  workspaceId: string | undefined,
): Promise<boolean> {
  const builder = new ParamBuilder();
  const collPh = collection !== undefined ? builder.bind(collection) : undefined;
  const wsPh = workspaceId !== undefined ? builder.bind(workspaceId) : undefined;
  const limitPh = builder.bind(exactScopeMax + 1);
  const result = await pool.query<{ scope_chunks: string | number }>(
    buildScopeProbeSql({ collPh, wsPh, limitPh }),
    builder.getParams(),
  );
  // count(*) is a bigint, which the driver hands over as text.
  const scopeChunks = Number(result.rows[0]?.scope_chunks);
  if (!Number.isInteger(scopeChunks)) {
    throw new RetrieverError('scope probe returned no chunk count', null, {
      collection: collection ?? null,
      workspace_id: workspaceId ?? null,
      rows: result.rows.length,
    });
  }
  return scopeChunks <= exactScopeMax;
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
    // ROADMAP-v2 M0 (ADR D3) — the column is the modality authority; the
    // metadata resolver is the legacy fallback for rows written before the column.
    content_type: row.content_type ?? extractContentType(row.metadata),
    // #81 — the media track is a nullable promoted column (NULL for non-video chunks).
    media_track: row.media_track === 'audio' || row.media_track === 'visual' ? row.media_track : null,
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
