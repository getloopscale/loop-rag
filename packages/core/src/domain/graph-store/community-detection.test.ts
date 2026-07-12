import { describe, expect, it } from 'vitest';

import { detectCommunities, type DetectionGraph } from './community-detection.js';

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
});
