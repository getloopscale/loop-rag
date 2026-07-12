/**
 * ROADMAP-v5.md M0 (GraphRAG global-sensemaking, plan T3.1) — the community-detection stage.
 *
 * Runs AFTER `extractStage` (which populates `graph_entities`/`graph_edges`). It reads the
 * WHOLE (workspace, collection) graph, clusters it with the pure `detectCommunities`, and
 * replaces the scope's communities via the `CommunityStore`. Community detection is a
 * per-collection concern (not per-document), so re-running it after each doc's extraction
 * keeps the community structure current. Best-effort by contract: the caller invokes it only
 * when the `graphCommunities` flag is on and swallows failures — communities are a derived
 * index over an already-committed graph (never a data-loss path). Returns the community count
 * so the worker can emit the `graph_communities_detected` metric (wiring pillar c).
 */
import type { Pool } from 'pg';

import {
  detectCommunities,
  type CommunityStore,
  type DetectionEdge,
  type DetectionEntity,
} from '../../graph-store/index.js';

export interface CommunitiesStageDeps {
  readonly communityStore: CommunityStore;
  readonly pool: Pool;
  /** Deterministic seed for Louvain (optional; detection defaults it). */
  readonly seed?: string;
}

export interface CommunitiesStageTarget {
  readonly doc_id: string;
  readonly collection_id: string;
}

export interface CommunitiesResult {
  readonly community_count: number;
}

export async function communitiesStage(
  deps: CommunitiesStageDeps,
  target: CommunitiesStageTarget,
): Promise<CommunitiesResult> {
  // Resolve the scope from the just-ingested document's chunks (mirrors extract-stage).
  const scopeRow = await deps.pool.query<{ workspace_id: string; collection_id: string }>(
    'SELECT workspace_id, collection_id FROM chunks WHERE document_id = $1 LIMIT 1',
    [target.doc_id],
  );
  if (scopeRow.rows.length === 0) return { community_count: 0 };
  const scope = {
    workspaceId: scopeRow.rows[0]!.workspace_id,
    collectionId: scopeRow.rows[0]!.collection_id,
  };

  // Read the whole scope's graph.
  const [entRows, edgeRows] = await Promise.all([
    deps.pool.query<{ id: string }>(
      'SELECT id FROM graph_entities WHERE workspace_id = $1 AND collection_id = $2',
      [scope.workspaceId, scope.collectionId],
    ),
    deps.pool.query<{ src_entity_id: string; dst_entity_id: string; weight: number; source_chunk_ids: string[] }>(
      'SELECT src_entity_id, dst_entity_id, weight, source_chunk_ids FROM graph_edges WHERE workspace_id = $1 AND collection_id = $2',
      [scope.workspaceId, scope.collectionId],
    ),
  ]);

  const entities: DetectionEntity[] = entRows.rows.map((r) => ({ id: r.id }));
  const edges: DetectionEdge[] = edgeRows.rows.map((r) => ({
    srcEntityId: r.src_entity_id,
    dstEntityId: r.dst_entity_id,
    weight: Number(r.weight),
    sourceChunkIds: r.source_chunk_ids ?? [],
  }));

  const communities = detectCommunities({ entities, edges }, deps.seed ? { seed: deps.seed } : {});
  await deps.communityStore.replaceCommunities(scope, communities);
  return { community_count: communities.length };
}
