/**
 * R2.1 — Keyword retriever via Postgres FTS (tsvector + ts_rank).
 *
 * Per ADR D1 (amended — code review #16): uses
 * `websearch_to_tsquery('english', query)` for matching and
 * `ts_rank(text_search, query)` for scoring. `websearch_to_tsquery` is safe
 * for raw user input — unlike `to_tsquery`, it never raises on multi-word or
 * malformed queries, so no exception-fallback is needed.
 *
 * Requires migration 0002_add_text_search.sql (tsvector generated column + GIN index).
 */
import type { Pool } from 'pg';

import { ScoredChunkSchema } from '../../contract/chunk/scored-chunk.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';

import { extractContentType } from './_internal/content-type.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter } from './filter-composer.js';
import { RetrieverError } from './types.js';
import type { Retriever } from './types.js';

export interface KeywordRetrieverOptions {
  pool: Pool;
}

interface RawKeywordRow {
  id: string;
  text: string;
  score: number | string;
  index: number;
  metadata: Record<string, unknown> | null;
  content_type: string | null;
  media_track: string | null;
  document_id: string;
  document_name: string;
  document_metadata: Record<string, unknown> | null;
}

export function createKeywordRetriever(opts: KeywordRetrieverOptions): Retriever {
  const { pool } = opts;

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      // M10 (/review ARCH-M10-02) — `recency_bias` + `max_chunks_per_document`
      // are VECTOR-strategy features today (recency needs `created_at`, absent
      // from the keyword SELECT). Reject them explicitly on the keyword strategy
      // (and thus hybrid, which delegates to keyword) rather than silently
      // ignoring an advertised knob — the honesty gap this milestone closes
      // (Rule 8, fail-fast). Vector support is the shipped path; keyword/hybrid
      // support is a follow-up.
      if (Boolean(params.recency_bias) || params.max_chunks_per_document != null) {
        throw new RetrieverError('recency_bias / max_chunks_per_document not supported for the keyword strategy', null, {
          feature: params.recency_bias ? 'recency_bias' : 'max_chunks_per_document',
          strategy: params.strategy,
          supported_strategies: ['vector'],
        });
      }
      if (params.top_k === 0) return [];

      const builder = new ParamBuilder();
      const queryPh = builder.bind(params.query);
      const filterRes = composeFilter(params.filter, builder);
      const collPh =
        params.collection !== undefined ? builder.bind(params.collection) : undefined;
      // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
      const wsPh =
        params.workspaceId !== undefined ? builder.bind(params.workspaceId) : undefined;
      const limitPh = builder.bind(params.top_k);

      // Code review #16: `to_tsquery` RAISES a Postgres syntax error on any
      // multi-word or operator-bearing user input (e.g. "vector database",
      // "foo & ("). The previous COALESCE(to_tsquery, plainto_tsquery) fallback
      // could never catch it because COALESCE only handles NULL, not exceptions
      // — so user-controlled queries crashed the retriever. `websearch_to_tsquery`
      // is purpose-built for raw user input: it parses web-search syntax
      // (quoted phrases, OR, -negation) and NEVER raises on malformed input.
      const tsQueryExpr = `websearch_to_tsquery('english', ${queryPh})`;

      const conditions = ['c.text_search @@ ' + tsQueryExpr];
      if (filterRes.where !== '') conditions.push(filterRes.where);
      if (collPh !== undefined) conditions.push(`c.collection_id = ${collPh}`);
      if (wsPh !== undefined) conditions.push(`c.workspace_id = ${wsPh}`);

      const sql = `
        SELECT
          c.id, c.text, c.index, c.metadata, c.content_type, c.media_track,
          c.document_id, d.name AS document_name, d.metadata AS document_metadata,
          ts_rank(c.text_search, ${tsQueryExpr}) AS score
        FROM chunks c
        JOIN documents d ON d.id = c.document_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY score DESC
        LIMIT ${limitPh}
      `;

      try {
        const result = await pool.query<RawKeywordRow>(sql, builder.getParams());
        return result.rows.map((row) => mapKeywordRow(row));
      } catch (err) {
        throw new RetrieverError(
          'keyword retrieval failed',
          err,
          { query: params.query },
        );
      }
    },
  };
}

function mapKeywordRow(row: RawKeywordRow): ScoredChunk {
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
    // ROADMAP-v2 M0 (ADR D3) — column authority; metadata resolver is the fallback.
    content_type: row.content_type ?? extractContentType(row.metadata),
    // #81 — nullable media track (NULL for non-video chunks).
    media_track: row.media_track === 'audio' || row.media_track === 'visual' ? row.media_track : null,
  };
  const parsed = ScoredChunkSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new RetrieverError(
      'keyword row failed ScoredChunkSchema validation',
      parsed.error,
      { row_id: row.id },
    );
  }
  return parsed.data;
}
