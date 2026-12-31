/**
 * R2.1 — Keyword retriever via Postgres FTS (tsvector + ts_rank).
 *
 * `looprag_search_query` and `looprag_search_words` (migration 0032) read the question with the
 * rules of English, Portuguese and Spanish. They are safe for raw user input: they never raise.
 *
 * A passage is found by any word of the question, in its text, in the name of its document or in the
 * sections above it. A word weighs by how rare it is, and `ts_rank` breaks the tie (#545). Asking for
 * every word found nothing for most questions (#359).
 */

import { ScoredChunkSchema } from 'looprag-contract/chunk';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import { candidateLimit } from './_internal/candidate-limit.js';
import { capChunksPerDocument } from './_internal/cap-per-document.js';
import { bindCollection } from './_internal/collection-scope.js';
import { extractContentType } from './_internal/content-type.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { applyRecencyBias, RECENCY_DECAY_DEFAULT } from './_internal/recency-bias.js';
import { composeFilter } from './filter-composer.js';
import { RetrieverError } from './types.js';
import type { Retriever } from './types.js';

/** Quotes and - have a meaning of their own. */
const SAYS_MORE = /"|(?:^|\s)-\S/;

/** What `ts_rank` adds next to the weights of the words: enough to break a tie, and no more. */
const RANK_SHARE = 0.001;

export interface KeywordRetrieverOptions {
  pool: Pool;
  /**
   * Return only the passages that have every word of the question, or, when some of its words have a
   * digit, every one of those. Default: any word is enough.
   */
  everyWord?: boolean;
  /** The clock of `recency_bias`. Tests set it. */
  now?: () => number;
  /** How fast the recency bias fades. */
  recencyDecay?: number;
}

/**
 * The words that a passage must have. A code or a number tells which passage it is, and the words
 * around it are often others: "pump N-021" is "Model N-021" in the data sheet.
 */
function required(question: string): string {
  if (SAYS_MORE.test(question)) return question;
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
  created_at: Date | string;
  document_name: string;
  document_metadata: Record<string, unknown> | null;
}

export function createKeywordRetriever(opts: KeywordRetrieverOptions): Retriever {
  const { pool, everyWord = false, now = Date.now, recencyDecay = RECENCY_DECAY_DEFAULT } = opts;

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      if (params.top_k === 0) return [];

      const builder = new ParamBuilder();
      const queryPh = builder.bind(params.query);
      const requiredPh = builder.bind(everyWord ? required(params.query) : params.query);
      const filterRes = composeFilter(params.filter, builder);
      const collPh = bindCollection(builder, params.collection);
      // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
      const wsPh =
        params.workspaceId !== undefined ? builder.bind(params.workspaceId) : undefined;
      const limitPh = builder.bind(candidateLimit(params));

      const conditions: string[] = [];
      if (filterRes.where !== '') conditions.push(filterRes.where);
      if (collPh !== undefined) conditions.push(`c.collection_id = ${collPh}`);
      if (wsPh !== undefined) conditions.push(`c.workspace_id = ${wsPh}`);

      // The condition on the words can use the index only inside the function (migration 0044).
      const passagesWith = (query: string): string =>
        wsPh === undefined
          ? `(SELECT id FROM chunks WHERE text_search @@ ${query})`
          : `looprag_passages_with(${query}, ${wsPh})`;
      // Any word is enough, unless the question asks for all of them, for a sentence or without a word.
      const strict = everyWord || SAYS_MORE.test(params.query);

      // Each word is asked to the index apart, which reads no passage. Comparing the words of every passage
      // took most of the time. Only the passages that dispute the last places need `ts_rank`.
      // How rare a word is comes from the passages that this search may read and that have any of its words.
      // So no other workspace, and nothing out of reach of the person, changes the weight of a word.
      const sql = `
        WITH asked AS MATERIALIZED (
          SELECT looprag_search_query(${requiredPh}, ${everyWord}) AS query, looprag_search_words(${queryPh}) AS words
        ), found AS MATERIALIZED (
          SELECT passage.id, array_agg(w.n) AS has
          FROM asked, unnest(asked.words) WITH ORDINALITY AS w(word, n), LATERAL ${passagesWith('w.word')} AS passage
          GROUP BY passage.id
        ), matched AS MATERIALIZED (
          SELECT c.id, found.has
          FROM found
          ${strict ? `JOIN (SELECT passage.id FROM asked, LATERAL ${passagesWith('asked.query')} AS passage) AS allowed ON allowed.id = found.id` : ''}
          JOIN chunks c ON c.id = found.id
          JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
          ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
        ), weights AS MATERIALIZED (
          SELECT w.n, ln(1 + (SELECT count(*) FROM matched)::float8 / greatest(count(hit.n), 1)) AS weight
          FROM asked, generate_subscripts(asked.words, 1) AS w(n)
          LEFT JOIN (SELECT unnest(has) AS n FROM matched) AS hit ON hit.n = w.n
          GROUP BY w.n
        ), weighed AS MATERIALIZED (
          SELECT matched.id, (SELECT sum(weight) FROM weights WHERE n = ANY (matched.has)) AS weight FROM matched
        ), best AS (
          SELECT weighed.id,
                 (weighed.weight + ${RANK_SHARE} * ts_rank(c.text_search, asked.query))
                   / ((SELECT sum(weight) FROM weights) + ${RANK_SHARE}) AS score
          FROM asked, weighed JOIN chunks c ON c.id = weighed.id
          WHERE weighed.weight >= coalesce(
            (SELECT weight FROM weighed ORDER BY weight DESC OFFSET ${limitPh} - 1 LIMIT 1), 0) - 1e-9
          ORDER BY score DESC, weighed.id
          LIMIT ${limitPh}
        )
        SELECT
          c.id, c.text, c.index, c.metadata, c.content_type, c.media_track,
          c.document_id, c.created_at, d.name AS document_name, d.metadata AS document_metadata, best.score
        FROM best JOIN chunks c ON c.id = best.id JOIN documents d ON d.id = c.document_id
        ORDER BY best.score DESC, c.id
      `;

      try {
        const result = await pool.query<RawKeywordRow>(sql, builder.getParams());
        const rows = result.rows.map((row) => ({ ...row, score: Number(row.score) }));
        const ranked = params.recency_bias ? applyRecencyBias(rows, now(), recencyDecay) : rows;
        const found = ranked.map((row) => mapKeywordRow(row));
        const capped =
          params.max_chunks_per_document != null ? capChunksPerDocument(found, params.max_chunks_per_document) : found;
        return capped.slice(0, params.top_k);
      } catch (err) {
        throw new RetrieverError('keyword retrieval failed', err);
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
