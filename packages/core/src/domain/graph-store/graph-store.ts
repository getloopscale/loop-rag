/**
 * ROADMAP.md M19 (GraphRAG Stage 1, plan ADR D1) — the pgvector-native graph store.
 *
 * A narrow port over the `graph_entities` / `graph_edges` tables. Upserts are
 * idempotent by the scope-unique indexes (mirrors the M11 ON CONFLICT pattern at
 * `insert-chunks-embeddings.ts`): re-ingesting a changed document accumulates
 * `mention_count` / edge `weight` instead of duplicating rows. Edges are undirected
 * (canonicalized so `src_entity_id <= dst_entity_id`). Workspace-scoped (Model-B
 * tenancy). A driver failure surfaces as a typed `GraphStoreError` (Rule 8). No Neo4j.
 */
import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import type { ExtractedEdge, ExtractedEntity } from '../extraction/graph-extractor.js';

/** Raised on any graph-store persistence failure — typed, carries the cause. */
export class GraphStoreError extends Error {
  override readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'GraphStoreError';
    this.cause = cause;
  }
}

/** The workspace + collection a batch of graph rows belongs to. */
export interface GraphScope {
  readonly workspaceId: string;
  readonly collectionId: string;
}

/** One entity to upsert (identity = normalized name within the scope). */
export interface GraphEntityInput {
  readonly name: string;
  readonly normalizedName: string;
  readonly type?: string;
  /** How many times it was mentioned in this batch (accumulated on conflict). */
  readonly mentionCount?: number;
}

/** One undirected edge to upsert, referencing entity ids resolved via `upsertEntities`. */
export interface GraphEdgeInput {
  readonly srcEntityId: string;
  readonly dstEntityId: string;
  readonly weight?: number;
  /** The chunk this co-occurrence was observed in (unioned on conflict). */
  readonly sourceChunkId: string;
  /** LLM relationship description (ROADMAP-v6 M2); defaults to '' (heuristic). */
  readonly description?: string;
}

/** A cached LLM extraction (ROADMAP-v6 M1) — the parsed output + its token cost. */
export interface CachedExtraction {
  readonly entities: readonly ExtractedEntity[];
  readonly edges: readonly ExtractedEdge[];
  readonly tokens: number;
}

/** M10 — one node in the read-for-visualization graph view. */
export interface GraphNodeView {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  /** Number of edges touching this entity (used to size + rank nodes). */
  readonly degree: number;
  /** The community this entity belongs to at the requested level, or null. */
  readonly communityKey: string | null;
}
/** M10 — one edge in the read-for-visualization graph view (undirected). */
export interface GraphEdgeView {
  readonly source: string;
  readonly target: string;
  readonly weight: number;
}
/** M10 — the top-N-by-degree subgraph for a collection at a Leiden level. */
export interface GraphView {
  readonly nodes: readonly GraphNodeView[];
  readonly edges: readonly GraphEdgeView[];
}

export interface GraphStore {
  /** Upsert entities; returns a map of normalizedName → persisted entity id (new or existing). */
  upsertEntities(scope: GraphScope, entities: readonly GraphEntityInput[]): Promise<Map<string, string>>;
  /** Upsert undirected edges (pairs MUST be unique within the batch); returns rows affected. */
  upsertEdges(scope: GraphScope, edges: readonly GraphEdgeInput[]): Promise<number>;
  /** Count entities + edges for a workspace (tenant-isolation assertion helper). */
  countByWorkspace(workspaceId: string): Promise<{ entities: number; edges: number }>;
  /**
   * M10 — read the persisted graph for visualization: the top-`limit` entities by degree, the
   * edges among exactly those entities, and each node's community at `level`. Read-only; scoped
   * to (workspace, collection). Top-N-by-degree keeps the payload bounded on large graphs.
   */
  listGraph(scope: GraphScope, opts: { level: number; limit: number }): Promise<GraphView>;
  /** ROADMAP-v6 M1: read a cached extraction by content sha; null on miss. */
  getCachedExtraction(scope: GraphScope, extractionSha: string): Promise<CachedExtraction | null>;
  /** ROADMAP-v6 M1: cache an extraction by content sha (idempotent on the scope+sha unique index). */
  putCachedExtraction(scope: GraphScope, extractionSha: string, extraction: CachedExtraction): Promise<void>;
}

type Queryable = Pick<Pool | PoolClient, 'query'>;

export function createGraphStore(db: Queryable): GraphStore {
  return {
    async upsertEntities(scope, entities) {
      const map = new Map<string, string>();
      if (entities.length === 0) return map;
      // Dedupe by normalized name within the batch (ON CONFLICT cannot touch a row
      // twice in one statement); sum mention counts of duplicates.
      const byNorm = new Map<string, GraphEntityInput>();
      for (const e of entities) {
        const prior = byNorm.get(e.normalizedName);
        byNorm.set(e.normalizedName, {
          name: e.name,
          normalizedName: e.normalizedName,
          type: e.type ?? 'entity',
          mentionCount: (prior?.mentionCount ?? 0) + (e.mentionCount ?? 1),
        });
      }
      const rows = [...byNorm.values()];
      const ids = rows.map(() => randomUUID());
      try {
        const res = await db.query<{ id: string; normalized_name: string }>(
          `INSERT INTO graph_entities (id, workspace_id, collection_id, name, normalized_name, type, mention_count)
           SELECT id, $1, $2, n, nn, t, mc
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::int[]) AS u(id, n, nn, t, mc)
           ON CONFLICT (workspace_id, collection_id, normalized_name)
           DO UPDATE SET mention_count = graph_entities.mention_count + EXCLUDED.mention_count
           RETURNING id, normalized_name`,
          [
            scope.workspaceId,
            scope.collectionId,
            ids,
            rows.map((r) => r.name),
            rows.map((r) => r.normalizedName),
            rows.map((r) => r.type ?? 'entity'),
            rows.map((r) => r.mentionCount ?? 1),
          ],
        );
        for (const r of res.rows) map.set(r.normalized_name, r.id);
        return map;
      } catch (err) {
        throw new GraphStoreError('failed to upsert graph entities', err);
      }
    },

    async upsertEdges(scope, edges) {
      if (edges.length === 0) return 0;
      // Canonicalize undirected pairs (src <= dst) + dedupe within the batch,
      // summing weight and unioning source chunk ids.
      const byPair = new Map<string, { src: string; dst: string; weight: number; chunkId: string; description: string }>();
      for (const e of edges) {
        if (e.srcEntityId === e.dstEntityId) continue; // no self-edges
        const [src, dst] =
          e.srcEntityId <= e.dstEntityId ? [e.srcEntityId, e.dstEntityId] : [e.dstEntityId, e.srcEntityId];
        const key = `${src}\x00${dst}`;
        const prior = byPair.get(key);
        byPair.set(key, {
          src,
          dst,
          weight: (prior?.weight ?? 0) + (e.weight ?? 1),
          chunkId: e.sourceChunkId, // one chunk per call in practice; unioned on conflict
          // Keep the FIRST non-empty description (ROADMAP-v6 M2). Deliberately NOT a
          // concatenation of all descriptions (the plan's Unresolved Question) — a single
          // representative description avoids unbounded growth across many chunks.
          description: prior?.description !== undefined && prior.description !== '' ? prior.description : (e.description ?? ''),
        });
      }
      const rows = [...byPair.values()];
      if (rows.length === 0) return 0;
      try {
        const res = await db.query(
          `INSERT INTO graph_edges (id, workspace_id, collection_id, src_entity_id, dst_entity_id, weight, description, source_chunk_ids)
           SELECT id, $1, $2, src, dst, w, descr, ARRAY[cid]
           FROM unnest($3::text[], $4::text[], $5::text[], $6::int[], $7::text[], $8::text[]) AS u(id, src, dst, w, cid, descr)
           ON CONFLICT (workspace_id, collection_id, src_entity_id, dst_entity_id)
           DO UPDATE SET weight = graph_edges.weight + EXCLUDED.weight,
                         description = COALESCE(NULLIF(graph_edges.description, ''), EXCLUDED.description),
                         source_chunk_ids = (
                           SELECT array_agg(DISTINCT x)
                           FROM unnest(graph_edges.source_chunk_ids || EXCLUDED.source_chunk_ids) AS x
                         )`,
          [
            scope.workspaceId,
            scope.collectionId,
            rows.map(() => randomUUID()),
            rows.map((r) => r.src),
            rows.map((r) => r.dst),
            rows.map((r) => r.weight),
            rows.map((r) => r.chunkId),
            rows.map((r) => r.description),
          ],
        );
        return res.rowCount ?? 0;
      } catch (err) {
        throw new GraphStoreError('failed to upsert graph edges', err);
      }
    },

    async countByWorkspace(workspaceId) {
      try {
        const [ents, edges] = await Promise.all([
          db.query<{ c: string }>('SELECT count(*)::text AS c FROM graph_entities WHERE workspace_id = $1', [
            workspaceId,
          ]),
          db.query<{ c: string }>('SELECT count(*)::text AS c FROM graph_edges WHERE workspace_id = $1', [
            workspaceId,
          ]),
        ]);
        return { entities: Number(ents.rows[0]?.c ?? 0), edges: Number(edges.rows[0]?.c ?? 0) };
      } catch (err) {
        throw new GraphStoreError('failed to count graph rows by workspace', err);
      }
    },

    async getCachedExtraction(scope, extractionSha) {
      try {
        const res = await db.query<{ entities: unknown; edges: unknown; tokens: number }>(
          `SELECT entities, edges, tokens FROM graph_extraction_cache
           WHERE workspace_id = $1 AND collection_id = $2 AND extraction_sha = $3`,
          [scope.workspaceId, scope.collectionId, extractionSha],
        );
        const row = res.rows[0];
        if (row === undefined) return null;
        return {
          entities: row.entities as ExtractedEntity[],
          edges: row.edges as ExtractedEdge[],
          tokens: Number(row.tokens),
        };
      } catch (err) {
        throw new GraphStoreError('failed to read extraction cache', err);
      }
    },

    async putCachedExtraction(scope, extractionSha, extraction) {
      try {
        await db.query(
          `INSERT INTO graph_extraction_cache (id, workspace_id, collection_id, extraction_sha, entities, edges, tokens)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
           ON CONFLICT (workspace_id, collection_id, extraction_sha) DO NOTHING`,
          [
            randomUUID(),
            scope.workspaceId,
            scope.collectionId,
            extractionSha,
            JSON.stringify(extraction.entities),
            JSON.stringify(extraction.edges),
            extraction.tokens,
          ],
        );
      } catch (err) {
        throw new GraphStoreError('failed to write extraction cache', err);
      }
    },

    async listGraph(scope, opts) {
      const limit = Math.max(1, Math.min(opts.limit, 2000)); // bound the payload
      try {
        // Top-N entities by degree (degree = edges touching the entity), with the community_key
        // at the requested level. Degree is aggregated over the union of edge endpoints so the
        // cost is O(edges), not O(entities × edges).
        const nodesRes = await db.query<{
          id: string;
          name: string;
          type: string;
          degree: string;
          community_key: string | null;
        }>(
          `WITH deg AS (
             SELECT ent, COUNT(*)::int AS degree
             FROM (
               SELECT src_entity_id AS ent FROM graph_edges WHERE workspace_id = $1 AND collection_id = $2
               UNION ALL
               SELECT dst_entity_id AS ent FROM graph_edges WHERE workspace_id = $1 AND collection_id = $2
             ) x
             GROUP BY ent
           )
           SELECT e.id, e.name, e.type,
                  COALESCE(d.degree, 0) AS degree,
                  (SELECT c.community_key
                     FROM graph_community_members m
                     JOIN graph_communities c ON c.id = m.community_id
                    WHERE m.entity_id = e.id
                      AND c.workspace_id = $1 AND c.collection_id = $2 AND c.level = $3
                    LIMIT 1) AS community_key
           FROM graph_entities e
           LEFT JOIN deg d ON d.ent = e.id
           WHERE e.workspace_id = $1 AND e.collection_id = $2
           ORDER BY COALESCE(d.degree, 0) DESC, e.name ASC
           LIMIT $4`,
          [scope.workspaceId, scope.collectionId, opts.level, limit],
        );
        const nodes = nodesRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          type: r.type,
          degree: Number(r.degree),
          communityKey: r.community_key,
        }));
        if (nodes.length === 0) return { nodes: [], edges: [] };
        const ids = nodes.map((n) => n.id);
        // Only edges whose BOTH endpoints are in the returned node set (a self-contained subgraph).
        const edgesRes = await db.query<{ source: string; target: string; weight: number }>(
          `SELECT src_entity_id AS source, dst_entity_id AS target, weight
           FROM graph_edges
           WHERE workspace_id = $1 AND collection_id = $2
             AND src_entity_id = ANY($3::text[]) AND dst_entity_id = ANY($3::text[])`,
          [scope.workspaceId, scope.collectionId, ids],
        );
        const edges = edgesRes.rows.map((e) => ({
          source: e.source,
          target: e.target,
          weight: Number(e.weight),
        }));
        return { nodes, edges };
      } catch (err) {
        throw new GraphStoreError('failed to read graph', err);
      }
    },
  };
}
