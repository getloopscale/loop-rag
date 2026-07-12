/**
 * ROADMAP-v5.md M0 (GraphRAG global-sensemaking, plan ADR D2/D3/D5) — the pure,
 * no-LLM community-detection pass.
 *
 * Clusters the entity/edge graph into hierarchical communities with seeded Louvain
 * (`graphology-communities-louvain`, ADR D2). Deterministic: a fixed seed + fixed
 * entity insertion order yields identical output across runs. Keeps ALL connected
 * components (ADR D3 — no `use_lcc` data loss); isolated entities (no edges) form no
 * community. Each community carries its member entity ids and its intra-community-edge
 * chunk provenance (ADR D5 — union of `sourceChunkIds` of edges whose BOTH endpoints
 * are in the community). Levels are numbered coarsest-first: level 0 is the final
 * (coarsest) Louvain partition; higher levels are finer sub-communities with a
 * `parentKey` pointing at their coarser parent. Pure over an in-memory graph — no I/O.
 */
import { UndirectedGraph } from 'graphology';
import louvainDefault from 'graphology-communities-louvain';
import type { DetailedLouvainOutput, LouvainOptions } from 'graphology-communities-louvain';
import seedrandom from 'seedrandom';

// The package's default export is typed as a callable module namespace under this TS
// module resolution; `.detailed()` exists at runtime (verified). Narrow to the typed
// surface we use so callers get a checked signature.
const louvain = louvainDefault as unknown as {
  detailed(graph: UndirectedGraph, options?: LouvainOptions): DetailedLouvainOutput;
};

/** An entity node for detection (identity = its persisted id). */
export interface DetectionEntity {
  readonly id: string;
}

/** An undirected edge with its chunk provenance. */
export interface DetectionEdge {
  readonly srcEntityId: string;
  readonly dstEntityId: string;
  readonly weight: number;
  readonly sourceChunkIds: readonly string[];
}

/** The graph to cluster. */
export interface DetectionGraph {
  readonly entities: readonly DetectionEntity[];
  readonly edges: readonly DetectionEdge[];
}

export interface DetectCommunitiesOptions {
  /** Seed for deterministic Louvain (defaults to a fixed constant). */
  readonly seed?: string;
  /** Louvain resolution (defaults to 1.0). */
  readonly resolution?: number;
}

/** One detected community, ready to persist via the CommunityStore. */
export interface DetectedCommunity {
  /** "<level>:<louvain community id>" — unique within (scope, level). */
  readonly communityKey: string;
  /** 0 = coarsest (final partition); higher = finer. */
  readonly level: number;
  /** communityKey of the coarser parent, or null at level 0. */
  readonly parentKey: string | null;
  readonly memberEntityIds: string[];
  readonly sourceChunkIds: string[];
  readonly size: number;
}

const DEFAULT_SEED = '0xDEADBEEF';

/**
 * Cluster `graph` into hierarchical communities. Returns `[]` for an empty graph or
 * a graph with no edges (isolated entities cannot be clustered — ADR D3).
 */
export function detectCommunities(
  graph: DetectionGraph,
  options: DetectCommunitiesOptions = {},
): DetectedCommunity[] {
  if (graph.entities.length === 0 || graph.edges.length === 0) return [];

  const g = new UndirectedGraph();
  for (const e of graph.entities) g.addNode(e.id);
  for (const edge of graph.edges) {
    if (edge.srcEntityId === edge.dstEntityId) continue; // no self-edges
    if (!g.hasNode(edge.srcEntityId) || !g.hasNode(edge.dstEntityId)) continue; // edge to unknown entity
    g.mergeEdge(edge.srcEntityId, edge.dstEntityId, { weight: edge.weight });
  }
  if (g.size === 0) return []; // no usable edges

  const result = louvain.detailed(g, {
    rng: seedrandom(options.seed ?? DEFAULT_SEED),
    resolution: options.resolution ?? 1.0,
    getEdgeWeight: 'weight',
  });

  const nodes = g.nodes(); // index → entity id (matches dendrogram indexing)
  const nodeCount = nodes.length;

  // dendrogram[0] = finest (singletons), dendrogram[last] = coarsest (= final).
  // Order coarsest-first and drop any pure-singleton level (each node alone is not
  // a meaningful community). `orderedLevels[L]` maps nodeIndex → community id.
  const ordered = [...result.dendrogram]
    .reverse()
    .map((level) => Array.from(level))
    .filter((assignment) => new Set(assignment).size < nodeCount);

  // Fallback: if every dendrogram level was singletons but the flat `communities`
  // partition merged something, use it as the single coarsest level.
  if (ordered.length === 0) {
    const flat = nodes.map((id) => result.communities[id] ?? 0);
    if (new Set(flat).size < nodeCount) ordered.push(flat);
    else return [];
  }

  const out: DetectedCommunity[] = [];
  for (let level = 0; level < ordered.length; level++) {
    const assignment = ordered[level]!;
    const parentAssignment = level > 0 ? ordered[level - 1]! : null;

    // Group node indices by community id at this level.
    const byCommunity = new Map<number, number[]>();
    for (let i = 0; i < nodeCount; i++) {
      const c = assignment[i]!;
      const bucket = byCommunity.get(c);
      if (bucket) bucket.push(i);
      else byCommunity.set(c, [i]);
    }

    for (const [communityId, memberIndices] of byCommunity) {
      const memberIds = memberIndices.map((i) => nodes[i]!);
      const memberSet = new Set(memberIds);
      const chunks = new Set<string>();
      for (const edge of graph.edges) {
        // Intra-community RELATIONSHIPS only: distinct endpoints both in the community.
        // Self-edges (skipped at graph construction) are not relationships → no provenance.
        if (
          edge.srcEntityId !== edge.dstEntityId &&
          memberSet.has(edge.srcEntityId) &&
          memberSet.has(edge.dstEntityId)
        ) {
          for (const cid of edge.sourceChunkIds) chunks.add(cid);
        }
      }
      const parentKey =
        parentAssignment === null
          ? null
          : `${level - 1}:${parentAssignment[memberIndices[0]!]!}`;
      out.push({
        communityKey: `${level}:${communityId}`,
        level,
        parentKey,
        memberEntityIds: memberIds,
        sourceChunkIds: [...chunks].sort(),
        size: memberIds.length,
      });
    }
  }
  return out;
}
