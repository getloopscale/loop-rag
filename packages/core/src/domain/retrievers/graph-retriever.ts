/**
 * ROADMAP.md M20 (GraphRAG Stage 2, plan T1.1) — the query-anchored graph retriever.
 *
 * Implements the `Retriever` port (DIP — composes with the eval harness + API exactly
 * like vector/keyword/hybrid). It does NOT embed: it matches query 1-2-grams against
 * `graph_entities.normalized_name` (case-insensitive, so lowercase questions anchor),
 * then a BOUNDED recursive-CTE walk of `graph_edges` (hop budget clamped ≤ 3 — the
 * anti-orchestration guard, ADR D2) collects the chunks those edges carry, scored by
 * summed edge weight. No anchor → empty result (fail-closed). No Neo4j / no AGE.
 */
import type { Pool } from 'pg';

import { ScoredChunkSchema } from '../../contract/chunk/scored-chunk.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';
import { normalizeEntityName } from '../extraction/index.js';

import type { Retriever } from './types.js';
import { RetrieverError } from './types.js';

const DEFAULT_HOP_BUDGET = 2;
const MAX_HOP_BUDGET = 3;
const TOKEN = /[\p{L}\p{N}]+/gu;

export interface GraphRetrieverOptions {
  readonly pool: Pool;
  /** Recursive-CTE traversal depth. Default 2, clamped to [1, 3] (ADR D2 anti-orchestration). */
  readonly hopBudget?: number;
}

/** Build normalized 1- and 2-grams from a query — the anchors matched against stored entities. */
export function queryAnchors(query: string): string[] {
  const tokens = [...query.matchAll(TOKEN)].map((m) => m[0]);
  const grams = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    grams.add(normalizeEntityName(tokens[i]!));
    if (i + 1 < tokens.length) grams.add(normalizeEntityName(`${tokens[i]!} ${tokens[i + 1]!}`));
  }
  grams.delete('');
  return [...grams];
}

interface RawRow {
  id: string;
  text: string;
  index: number;
  metadata: unknown;
  content_type: string | null;
  media_track: string | null;
  document_id: string;
  document_name: string;
  document_metadata: unknown;
  score: string | number;
}

function clampHopBudget(v: number | undefined): number {
  const n = v ?? DEFAULT_HOP_BUDGET;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.floor(n), MAX_HOP_BUDGET);
}

export function createGraphRetriever(options: GraphRetrieverOptions): Retriever {
  const pool = options.pool;
  const hopBudget = clampHopBudget(options.hopBudget);

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      const anchors = queryAnchors(params.query);
      if (anchors.length === 0 || params.top_k === 0) return [];

      const ws = params.workspaceId ?? null;
      const coll = params.collection ?? null;

      let result;
      try {
        result = await pool.query<RawRow>(
          `WITH RECURSIVE
             seeds AS (
               SELECT id AS entity_id FROM graph_entities
               WHERE normalized_name = ANY($1::text[])
                 AND ($3::text IS NULL OR workspace_id = $3)
                 AND ($4::text IS NULL OR collection_id = $4)
             ),
             reach(entity_id, hop) AS (
               SELECT entity_id, 0 FROM seeds
               UNION ALL
               SELECT CASE WHEN e.src_entity_id = r.entity_id THEN e.dst_entity_id ELSE e.src_entity_id END, r.hop + 1
               FROM reach r
               JOIN graph_edges e
                 ON (e.src_entity_id = r.entity_id OR e.dst_entity_id = r.entity_id)
                AND ($3::text IS NULL OR e.workspace_id = $3)
                AND ($4::text IS NULL OR e.collection_id = $4)
               WHERE r.hop < $2
             ),
             reached AS (SELECT DISTINCT entity_id FROM reach),
             edge_chunks AS (
               SELECT unnest(e.source_chunk_ids) AS chunk_id, e.weight
               FROM graph_edges e
               JOIN reached a ON a.entity_id = e.src_entity_id
               JOIN reached b ON b.entity_id = e.dst_entity_id
               WHERE ($3::text IS NULL OR e.workspace_id = $3)
                 AND ($4::text IS NULL OR e.collection_id = $4)
             ),
             scored AS (SELECT chunk_id, SUM(weight) AS gscore FROM edge_chunks GROUP BY chunk_id)
           SELECT c.id, c.text, c.index, c.metadata, c.content_type, c.media_track, c.document_id,
                  d.name AS document_name, d.metadata AS document_metadata, s.gscore::float AS score
           FROM scored s
           JOIN chunks c ON c.id = s.chunk_id
           JOIN documents d ON d.id = c.document_id
           WHERE ($3::text IS NULL OR c.workspace_id = $3)
           ORDER BY s.gscore DESC, c.id
           LIMIT $5`,
          [anchors, hopBudget, ws, coll, params.top_k],
        );
      } catch (err) {
        throw new RetrieverError('graph retrieval failed', err, { anchors: anchors.length });
      }

      return result.rows.map((row) => mapRow(row));
    },
  };
}

function mapRow(row: RawRow): ScoredChunk {
  const score = typeof row.score === 'string' ? Number.parseFloat(row.score) : row.score;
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
    content_type: row.content_type ?? 'text',
    // #81 — nullable media track (NULL for non-video chunks).
    media_track: row.media_track === 'audio' || row.media_track === 'visual' ? row.media_track : null,
  };
  const parsed = ScoredChunkSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new RetrieverError('graph row failed ScoredChunkSchema validation', parsed.error, {
      row_id: row.id,
    });
  }
  return parsed.data;
}
