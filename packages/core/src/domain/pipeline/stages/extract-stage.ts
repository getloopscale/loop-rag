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
  /** ROADMAP-v6 M1 — when present, the LLM cache path is active: each chunk's
   * extraction is looked up by `cacheKey(text)` (hit → zero LLM), else extracted +
   * cached. Absent (heuristic path) → no caching, unchanged behavior. */
  readonly cacheKey?: (text: string) => string;
  /** ROADMAP-v6 M1 — per-run token ceiling; extraction halts fail-closed once
   * `tokensUsed >= tokenCap` (already-extracted rows intact). */
  readonly tokenCap?: number;
  /** ROADMAP-v6 M1 — the extractor's `onUsage` writes the last call's token count
   * here so the stage can meter it. Shared mutable ref set by the composition root. */
  readonly lastUsage?: { total: number };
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
  let generated = 0;
  let reused = 0;
  let tokensUsed = 0;
  let halted = false;

  for (const chunk of chunks.rows) {
    let entities;
    let edges;

    if (deps.cacheKey !== undefined) {
      // ROADMAP-v6 M1 — LLM cache path: reuse on a content-sha hit (zero LLM).
      const sha = deps.cacheKey(chunk.text);
      const cached = await deps.graphStore.getCachedExtraction(scope, sha);
      if (cached !== null) {
        entities = cached.entities;
        edges = cached.edges;
        reused += 1;
      } else {
        // Fail-closed ceiling: stop making NEW LLM calls once the cap is reached
        // (already-extracted + cached rows stay intact).
        if (deps.tokenCap !== undefined && tokensUsed >= deps.tokenCap) {
          halted = true;
          break;
        }
        // `lastUsage` is written by the extractor's onUsage during this await, then
        // read below. Safe because ingest runs one document at a time through a single
        // sequential pg-boss worker (no concurrent extractStage). A future batchSize>1
        // MUST switch to a per-call usage sink before sharing an extractor across docs.
        if (deps.lastUsage !== undefined) deps.lastUsage.total = 0;
        const extraction = await deps.extractor.extract(chunk.text);
        entities = extraction.entities;
        edges = extraction.edges;
        const chunkTokens = deps.lastUsage?.total ?? 0;
        tokensUsed += chunkTokens;
        generated += 1;
        // Do NOT cache an empty extraction: a transient LLM failure degrades to
        // `{[],[]}` (best-effort), and caching that would permanently poison the chunk
        // with an empty graph. Leaving it uncached lets the next ingest retry.
        if (entities.length > 0 || edges.length > 0) {
          await deps.graphStore.putCachedExtraction(scope, sha, { entities, edges, tokens: chunkTokens });
        }
      }
    } else {
      // Heuristic (or uncached) path — unchanged behavior.
      const extraction = await deps.extractor.extract(chunk.text);
      entities = extraction.entities;
      edges = extraction.edges;
    }

    if (entities.length === 0) continue;

    const idByName = await deps.graphStore.upsertEntities(scope, entities);
    entity_count += idByName.size;

    const edgeInputs: GraphEdgeInput[] = [];
    for (const e of edges) {
      const src = idByName.get(e.srcNormalizedName);
      const dst = idByName.get(e.dstNormalizedName);
      if (src === undefined || dst === undefined) continue; // extractor only edges known entities
      edgeInputs.push({
        srcEntityId: src,
        dstEntityId: dst,
        weight: e.weight,
        sourceChunkId: chunk.id,
        ...(e.description !== undefined ? { description: e.description } : {}),
      });
    }
    if (edgeInputs.length > 0) edge_count += await deps.graphStore.upsertEdges(scope, edgeInputs);
  }

  // ROADMAP-v8 M4 — the sha-cache hit-rate: reused / (generated + reused). Omitted (undefined, never
  // NaN) at 0 chunks; conditionally spread to satisfy exactOptionalPropertyTypes.
  const processed = generated + reused;
  return deps.cacheKey !== undefined
    ? {
        entity_count,
        edge_count,
        generated,
        reused,
        tokensUsed,
        halted,
        ...(processed > 0 ? { cache_hit_rate: reused / processed } : {}),
      }
    : { entity_count, edge_count };
}
