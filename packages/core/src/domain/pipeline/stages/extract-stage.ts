/**
 * ROADMAP.md M19 (GraphRAG Stage 1, plan T2.2) — the cheap graph-extraction stage.
 *
 * Runs AFTER `storeStage` (it reads back the persisted chunks so it has real
 * `chunk_id`s for edge provenance). For each chunk it runs the dependency-free
 * `GraphExtractor` and upserts entities + co-occurrence edges into the graph store.
 * Best-effort by contract: the caller (`ingestImpl`) invokes it only when the
 * `graphExtraction` flag is on and swallows failures — the chunks are already
 * committed, the graph is a derived index (never a data-loss path).
 *
 * ROADMAP-v6 M0: the extractor is now awaited so an async (LLM) `GraphExtractor`
 * plugs in behind the same port; the sync heuristic is unaffected (await no-op).
 */
import type { Pool } from 'pg';

import type { GraphExtractor } from '../../extraction/index.js';
import type { GraphEdgeInput, GraphStore } from '../../graph-store/index.js';

import type { ExtractResult } from './types.js';

export interface ExtractStageDeps {
  readonly extractor: GraphExtractor;
  readonly graphStore: GraphStore;
  readonly pool: Pool;
}

export interface ExtractStageTarget {
  readonly doc_id: string;
  readonly collection_id: string;
}

export async function extractStage(
  deps: ExtractStageDeps,
  target: ExtractStageTarget,
): Promise<ExtractResult> {
  const chunks = await deps.pool.query<{
    id: string;
    text: string;
    workspace_id: string;
    collection_id: string;
  }>(
    'SELECT id, text, workspace_id, collection_id FROM chunks WHERE document_id = $1 ORDER BY index',
    [target.doc_id],
  );
  if (chunks.rows.length === 0) return { entity_count: 0, edge_count: 0 };

  const scope = {
    workspaceId: chunks.rows[0]!.workspace_id,
    collectionId: chunks.rows[0]!.collection_id,
  };

  let entity_count = 0;
  let edge_count = 0;
  for (const chunk of chunks.rows) {
    const { entities, edges } = await deps.extractor.extract(chunk.text);
    if (entities.length === 0) continue;

    const idByName = await deps.graphStore.upsertEntities(scope, entities);
    entity_count += idByName.size;

    const edgeInputs: GraphEdgeInput[] = [];
    for (const e of edges) {
      const src = idByName.get(e.srcNormalizedName);
      const dst = idByName.get(e.dstNormalizedName);
      if (src === undefined || dst === undefined) continue; // extractor only edges known entities
      edgeInputs.push({ srcEntityId: src, dstEntityId: dst, weight: e.weight, sourceChunkId: chunk.id });
    }
    if (edgeInputs.length > 0) edge_count += await deps.graphStore.upsertEdges(scope, edgeInputs);
  }
  return { entity_count, edge_count };
}
