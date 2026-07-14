import { describe, expect, it } from 'vitest';

import { communityReportHitRate, isCommunityHit } from './community-hit.js';

describe('communityReportHitRate (v8 M0 T2.1 — gold-free global metric)', () => {
  it('test_hit_rate_counts_only_global_stratum_cases', () => {
    // Factoid cases (with or without community_id) are ignored; only the one
    // global_sensemaking case counts, and it is a hit → 1.0.
    const cases = [
      { stratum: 'local_fact', retrieved: [{ metadata: { community_id: 'c1' } }] },
      { stratum: 'multi_hop', retrieved: [{}] },
      { stratum: 'global_sensemaking', retrieved: [{ metadata: { community_id: 'c2' } }] },
    ];
    expect(communityReportHitRate(cases)).toBe(1);
  });

  it('test_hit_when_any_retrieved_chunk_has_community_id', () => {
    // One tagged chunk among untagged ones ⇒ hit.
    const retrieved = [{}, { metadata: {} }, { metadata: { community_id: 'c9' } }];
    expect(isCommunityHit(retrieved)).toBe(true);
    expect(
      communityReportHitRate([{ stratum: 'global_sensemaking', retrieved }]),
    ).toBe(1);
  });

  it('test_no_hit_when_no_community_id_present', () => {
    // Vector fallback: no chunk carries a community_id ⇒ not a hit.
    const retrieved = [{}, { metadata: {} }, { metadata: {} }];
    expect(isCommunityHit(retrieved)).toBe(false);
    expect(
      communityReportHitRate([{ stratum: 'global_sensemaking', retrieved }]),
    ).toBe(0);
  });

  it('test_empty_global_set_returns_zero', () => {
    // No global cases ⇒ 0 (mirrors recallAtK empty-gold → 0).
    expect(communityReportHitRate([])).toBe(0);
    expect(communityReportHitRate([{ stratum: 'local_fact', retrieved: [] }])).toBe(0);
    expect(Number.isNaN(communityReportHitRate([]))).toBe(false);
  });
});
