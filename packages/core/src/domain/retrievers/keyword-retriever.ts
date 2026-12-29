/**
 * R2.1 — Keyword retriever via Postgres FTS (tsvector + ts_rank).
 *
 * `looprag_search_query` and `looprag_search_words` (migration 0032) read the question with the
 * rules of English, Portuguese and Spanish. They are safe for raw user input: they never raise.
 *
 * A passage is found by any word of the question. The ones with more of its words come first, a rare
 * word counts more than a common one, and `ts_rank` breaks the tie. Asking for every word found nothing for most questions (#359).
 */

import { ScoredChunkSchema } from 'looprag-contract/chunk';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import { extractContentType } from './_internal/content-type.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter } from './filter-composer.js';
import { RetrieverError } from './types.js';
import type { Retriever } from './types.js';

export interface KeywordRetrieverOptions {
  pool: Pool;
  /**
   * Return only the passages that have every word of the question, or, when some of its words have a
   * digit, every one of those. Default: any word is enough.
   */
  everyWord?: boolean;
}

/**
 * The words that a passage must have. A code or a number tells which passage it is, and the words
 * around it are often others: "pump N-021" is "Model N-021" in the data sheet.
 */
function required(question: string): string {
  // Quotes and - have a meaning of their own.
  if (/"|(?:^|\s)-\S/.test(question)) return question;
  const codes = question.split(/\s+/).filter((word) => /\d/.test(word));
  return codes.length > 0 ? codes.join(' ') : question;
}

export interface RawKeywordRow {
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
  const { pool, everyWord = false } = opts;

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
      const requiredPh = builder.bind(everyWord ? required(params.query) : params.query);
      const filterRes = composeFilter(params.filter, builder);
      const collPh =
        params.collection !== undefined ? builder.bind(params.collection) : undefined;
      // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
      const wsPh =
        params.workspaceId !== undefined ? builder.bind(params.workspaceId) : undefined;
      const limitPh = builder.bind(params.top_k);

      const conditions: string[] = [];
      if (filterRes.where !== '') conditions.push(filterRes.where);
      if (collPh !== undefined) conditions.push(`c.collection_id = ${collPh}`);
      if (wsPh !== undefined) conditions.push(`c.workspace_id = ${wsPh}`);

      // The condition on the words can use the index only inside the function (migration 0044).
      const matching =
        wsPh === undefined
          ? 'JOIN chunks c ON c.text_search @@ asked.query'
          : `JOIN LATERAL looprag_passages_with(asked.query, ${wsPh}) AS found ON true JOIN chunks c ON c.id = found.id`;

      // A word that few of the found passages have tells more than one that most of them have.
      const sql = `
        WITH asked AS MATERIALIZED (
          SELECT looprag_search_query(${requiredPh}, ${everyWord}) AS query, looprag_search_words(${queryPh}) AS words
        ),
        matched AS MATERIALIZED (
          SELECT c.id, ts_rank(c.text_search, asked.query) AS closeness,
                 ARRAY(SELECT number FROM unnest(asked.words) WITH ORDINALITY AS each(word, number)
                        WHERE c.text_search @@ word) AS has
            FROM asked
            ${matching}
            JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
            ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
        ),
        weights AS MATERIALIZED (
          SELECT number, ln(1 + (SELECT count(*) FROM matched)::float8 / count(*)) AS weight
            FROM matched, unnest(has) AS number
           GROUP BY number
        ),
        best AS (
          SELECT id, (closeness + coalesce((SELECT sum(weight) FROM weights WHERE number = ANY(has)), 0))
                     / (1 + coalesce((SELECT sum(weight) FROM weights), 0)) AS score
            FROM matched
           ORDER BY score DESC, id
           LIMIT ${limitPh}
        )
        SELECT
          c.id, c.text, c.index, c.metadata, c.content_type, c.media_track,
          c.document_id, d.name AS document_name, d.metadata AS document_metadata, best.score
        FROM best
        JOIN chunks c ON c.id = best.id
        JOIN documents d ON d.id = c.document_id
        ORDER BY best.score DESC, c.id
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

export function mapKeywordRow(row: RawKeywordRow): ScoredChunk {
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
