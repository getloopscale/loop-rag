/**
 * ROADMAP-v5.md M2 (GraphRAG global-sensemaking, plan ADR D1/D2/D3/D5) — the `strategy:'global'`
 * retriever. Answers corpus-level questions from the M1 community reports: embed the query, cosine
 * `<=>` over the coarsest-level community summaries' embeddings (`graph_communities.embedding`,
 * written by M1), take top-K, and return each report AS a `ScoredChunk` — mapped to a representative
 * SOURCE document (the document contributing the most of the community's provenance chunks) so the
 * answer path can cite real documents and the eval gate can match on `document_id`.
 *
 * Option A (blueprint ADR-M2-1): this is a Retriever over reports, NOT a map-reduce answer flow — the
 * existing Self-RAG/CRAG answer path synthesizes from the returned report chunks. Honest caveat: it is
 * "global over the top-K query-relevant community reports," not MS's whole-corpus map-reduce.
 *
 * Reuses the vector-retriever's query-embed + dimension guard + pgvector cosine path, and the M20
 * graph-retriever's fail-closed + `RetrieverError` + `ScoredChunkSchema` discipline. Read-only; DIP
 * (pool + embedder injected).
 */
import { toSql as pgvectorToSql } from 'pgvector';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import { ScoredChunkSchema } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';

import { RetrieverError } from './types.js';
import type { Retriever, VectorRetrieverOptions } from './types.js';
import { EMBEDDINGS_DIM } from './vector-retriever.js';

/** Global retriever options — the pool + the query embedder (same seam as the vector retriever). */
export type GlobalRetrieverOptions = Pick<VectorRetrieverOptions, 'pool' | 'embedder'> & {
  /**
   * ROADMAP-v8 M5 — when true, retrieve community reports from ALL Louvain levels (drop the
   * `c.level = 0` filter). Default (absent/false) keeps the production coarsest-level-only policy
   * byte-identical. A COMPOSITION-time knob (which retriever is wired), not a per-request param.
   */
  readonly allLevels?: boolean;
};

interface RawReportRow {
  id: string;
  text: string;
  community_key: string;
  source_chunk_ids: string[];
  score: string | number;
}

/**
 * Build a `Retriever` that answers global-sensemaking queries from community reports. Fail-closed:
 * `top_k===0` or no reports → `[]`. Any driver failure → typed `RetrieverError`.
 */
export function createGlobalRetriever(opts: GlobalRetrieverOptions): Retriever {
  const { pool, embedder } = opts;
  // ROADMAP-v8 M5 — the level policy is fixed at composition time. Default: coarsest level only
  // (`c.level = 0`, production). allLevels:true drops the filter (all Louvain levels). Static string,
  // no user input → no injection.
  const levelFilter = opts.allLevels === true ? '' : 'AND c.level = 0';

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      if (params.top_k === 0) return [];

      const vec = await embedder.embed(params.query);
      if (vec.length !== EMBEDDINGS_DIM) {
        throw new RetrieverError('embedder dimensions do not match schema', null, {
          expected: EMBEDDINGS_DIM,
          actual: vec.length,
        });
      }

      let rows: RawReportRow[];
      try {
        // Coarsest-level (D3) community reports with an embedding + summary, cosine-ranked.
        const res = await pool.query<RawReportRow>(
          // NULL-or-match scoping (mirrors the graph retriever): an unscoped call (no
          // workspaceId/collection, e.g. the eval harness) matches all; a scoped call
          // (Model-B, from the resolved Principal) filters exactly.
          `SELECT c.id, c.summary AS text, c.community_key, c.source_chunk_ids,
                  1 - (c.embedding <=> $1::vector) AS score
           FROM graph_communities c
           WHERE ($2::text IS NULL OR c.workspace_id = $2)
             AND ($3::text IS NULL OR c.collection_id = $3)
             AND c.embedding IS NOT NULL AND c.summary IS NOT NULL ${levelFilter}
           ORDER BY c.embedding <=> $1::vector ASC, c.id ASC
           LIMIT $4`,
          [
            pgvectorToSql(vec) as string,
            params.workspaceId ?? null,
            params.collection ?? null,
            params.top_k,
          ],
        );
        rows = res.rows;
      } catch (err) {
        throw new RetrieverError('global report retrieval failed', err, {
          strategy: 'global',
        });
      }

      const chunks: ScoredChunk[] = [];
      for (const row of rows) {
        const doc = await representativeDocument(pool, row.source_chunk_ids, params.workspaceId);
        if (doc === null) continue; // a report whose source docs are all gone → skip (D5 edge case)
        chunks.push(mapReport(row, doc));
      }
      return chunks;
    },
  };
}

/** Resolve the source document that contributed the most of a community's provenance chunks. */
async function representativeDocument(
  pool: GlobalRetrieverOptions['pool'],
  sourceChunkIds: string[],
  workspaceId: string | undefined,
): Promise<{ id: string; name: string; representativeChunkId: string; sourceDocumentIds: string[] } | null> {
  if (sourceChunkIds.length === 0) return null;
  try {
    const res = await pool.query<{ document_id: string; document_name: string; n: string; rep_chunk_id: string }>(
      `SELECT ch.document_id, d.name AS document_name, count(*)::text AS n, min(ch.id) AS rep_chunk_id
       FROM chunks ch
       JOIN documents d ON d.id = ch.document_id
       WHERE ch.id = ANY($1::text[])${workspaceId !== undefined ? ' AND ch.workspace_id = $2' : ''}
       GROUP BY ch.document_id, d.name
       ORDER BY count(*) DESC, ch.document_id ASC`,
      workspaceId !== undefined ? [sourceChunkIds, workspaceId] : [sourceChunkIds],
    );
    if (res.rows.length === 0) return null;
    return {
      id: res.rows[0]!.document_id,
      name: res.rows[0]!.document_name,
      // A real chunk id belonging to the representative document → the report-as-chunk's id
      // is schema-valid AND coherent with document_id.
      representativeChunkId: res.rows[0]!.rep_chunk_id,
      sourceDocumentIds: res.rows.map((r) => r.document_id),
    };
  } catch (err) {
    throw new RetrieverError('failed to resolve report source document', err);
  }
}

function mapReport(
  row: RawReportRow,
  doc: { id: string; name: string; representativeChunkId: string; sourceDocumentIds: string[] },
): ScoredChunk {
  const score = typeof row.score === 'string' ? Number.parseFloat(row.score) : row.score;
  const candidate = {
    id: doc.representativeChunkId,
    text: row.text,
    score,
    index: -1, // a report is not a positional chunk of a document
    metadata: { community_id: row.id, community_key: row.community_key, source_document_ids: doc.sourceDocumentIds },
    document_id: doc.id,
    document_name: doc.name,
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
  const parsed = ScoredChunkSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new RetrieverError('community report failed ScoredChunkSchema validation', parsed.error, {
      community_id: row.id,
    });
  }
  return parsed.data;
}
