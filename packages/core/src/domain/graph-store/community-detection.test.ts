import { describe, expect, it } from 'vitest';

import { detectCommunities, type DetectionEdge, type DetectionGraph } from './community-detection.js';

/** Two disconnected triangles a-b-c and d-e-f, with one weak bridge c-d. */
function twoClusterGraph(): DetectionGraph {
  return {
    entities: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id })),
    edges: [
      { srcEntityId: 'a', dstEntityId: 'b', weight: 5, sourceChunkIds: ['chA'] },
      { srcEntityId: 'b', dstEntityId: 'c', weight: 5, sourceChunkIds: ['chA'] },
      { srcEntityId: 'a', dstEntityId: 'c', weight: 5, sourceChunkIds: ['chA'] },
      { srcEntityId: 'd', dstEntityId: 'e', weight: 5, sourceChunkIds: ['chB'] },
      { srcEntityId: 'e', dstEntityId: 'f', weight: 5, sourceChunkIds: ['chB'] },
      { srcEntityId: 'd', dstEntityId: 'f', weight: 5, sourceChunkIds: ['chB'] },
      { srcEntityId: 'c', dstEntityId: 'd', weight: 1, sourceChunkIds: ['bridge'] },
    ],
  };
}

describe('detectCommunities', () => {
  it('detects_two_communities_for_two_disconnected_clusters', () => {
    const communities = detectCommunities(twoClusterGraph(), { seed: '42' });
    const level0 = communities.filter((c) => c.level === 0);
    expect(level0).toHaveLength(2);
    const memberSets = level0.map((c) => [...c.memberEntityIds].sort().join(','));
    expect(memberSets.sort()).toEqual(['a,b,c', 'd,e,f']);
    for (const c of level0) expect(c.size).toBe(3);
  });

  it('is_deterministic_across_runs', () => {
    const a = detectCommunities(twoClusterGraph(), { seed: '42' });
    const b = detectCommunities(twoClusterGraph(), { seed: '42' });
    expect(b).toEqual(a);
  });

  it('rolls_up_intra_community_edge_provenance', () => {
    const communities = detectCommunities(twoClusterGraph(), { seed: '42' }).filter((c) => c.level === 0);
    const clusterA = communities.find((c) => c.memberEntityIds.includes('a'))!;
    // only the intra-community edges (all carry 'chA') contribute; the c-d bridge is cross-community.
    expect(clusterA.sourceChunkIds).toEqual(['chA']);
    expect(clusterA.sourceChunkIds).not.toContain('bridge');
    const clusterB = communities.find((c) => c.memberEntityIds.includes('d'))!;
    expect(clusterB.sourceChunkIds).toEqual(['chB']);
  });

  it('empty_graph_returns_empty', () => {
    expect(detectCommunities({ entities: [], edges: [] })).toEqual([]);
  });

  it('isolated_entities_with_no_edges_are_excluded', () => {
    const communities = detectCommunities({
      entities: [{ id: 'x' }, { id: 'y' }],
      edges: [],
    });
    expect(communities).toEqual([]);
  });

  it('parent_links_invariant_holds_across_levels', () => {
    const communities = detectCommunities(twoClusterGraph(), { seed: '42' });
    const keys = new Set(communities.map((c) => c.communityKey));
    for (const c of communities) {
      if (c.level === 0) {
        expect(c.parentKey).toBeNull();
      } else {
        expect(c.parentKey).not.toBeNull();
        // parent is one coarser level and must resolve to an existing community
        expect(c.parentKey!.startsWith(`${c.level - 1}:`)).toBe(true);
        expect(keys.has(c.parentKey!)).toBe(true);
      }
    }
  });

  it('skips_self_edges_and_edges_to_unknown_entities', () => {
    // Negative case: a self-edge and an edge referencing a non-existent entity must be
    // skipped (not crash), leaving a clean two-node community from the one real edge.
    const communities = detectCommunities(
      {
        entities: [{ id: 'a' }, { id: 'b' }],
        edges: [
          { srcEntityId: 'a', dstEntityId: 'a', weight: 1, sourceChunkIds: ['self'] }, // self-edge
          { srcEntityId: 'a', dstEntityId: 'ghost', weight: 1, sourceChunkIds: ['x'] }, // unknown entity
          { srcEntityId: 'a', dstEntityId: 'b', weight: 1, sourceChunkIds: ['real'] },
        ],
      },
      { seed: '42' },
    );
    const l0 = communities.filter((c) => c.level === 0);
    expect(l0).toHaveLength(1);
    expect([...l0[0]!.memberEntityIds].sort()).toEqual(['a', 'b']);
    // provenance came only from the real intra-community edge (self/ghost skipped).
    expect(l0[0]!.sourceChunkIds).toEqual(['real']);
  });

  it('scale_note_clusters_a_larger_graph_correctly_and_deterministically', () => {
    // Scale note (M0 = correctness at a non-trivial, scale-representative size — NOT a
    // 1M ceiling, which is deferred since the entity graph is ≪ chunks): 20 disjoint
    // 5-cliques (100 entities, 200 intra edges) → exactly 20 level-0 communities, and the
    // clustering is byte-identical across repeat runs at this size.
    const entities: { id: string }[] = [];
    const edges: DetectionEdge[] = [];
    for (let k = 0; k < 20; k++) {
      const members = [0, 1, 2, 3, 4].map((i) => `n${k}_${i}`);
      for (const id of members) entities.push({ id });
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          edges.push({ srcEntityId: members[i]!, dstEntityId: members[j]!, weight: 5, sourceChunkIds: [`c${k}`] });
        }
      }
    }
    const graph: DetectionGraph = { entities, edges };
    const communities = detectCommunities(graph, { seed: '42' });

    const level0 = communities.filter((c) => c.level === 0);
    expect(level0).toHaveLength(20); // 20 disjoint cliques → 20 communities
    for (const c of level0) expect(c.size).toBe(5);
    // determinism holds at this size too
    expect(detectCommunities(graph, { seed: '42' })).toEqual(communities);
  });
});
