/**
 * Gold-free global-sensemaking metric (ROADMAP-v8 M0 T2.1, blueprint decision D1).
 *
 * Pure + deterministic — no I/O. Open-ended `global_sensemaking` questions have
 * no gold passage set, so recall@k is undefined for them (blueprint Q4/Q5). The
 * field measures global sensemaking with a gold-free signal instead: the
 * "provably-non-fallback community-report-hit" — a `strategy:'global'` retrieval
 * that returns a `metadata.community_id`-tagged chunk (a genuine community
 * report), NOT a silent vector fallback (which carries no `community_id`). This
 * reuses the existing community_id tagging (`global-retriever.ts` mapReport) and
 * the s018 dogfood contract (Don't-Reinvent, Rule 9).
 */

/** A retrieved result whose chunk MAY carry a community_id (global-retriever tag). */
interface CommunityTaggedChunk {
  readonly metadata?: { readonly community_id?: string };
}

/** An eval case with its retrieved results, buckets by optional stratum. */
interface CommunityHitCase {
  readonly stratum?: string;
  readonly retrieved: readonly CommunityTaggedChunk[];
}

/**
 * True iff any retrieved chunk carries a string `community_id` — the
 * provably-non-fallback signal (a genuine community report, not a vector
 * fallback). Missing metadata / community_id / empty retrieved → not a hit.
 */
export function isCommunityHit(retrieved: readonly CommunityTaggedChunk[]): boolean {
  return retrieved.some((r) => typeof r.metadata?.community_id === 'string');
}

/**
 * Fraction of `global_sensemaking` cases whose retrieval produced ≥1
 * community_id-tagged chunk. Non-global cases are ignored; an empty global set
 * returns 0 (mirrors `recallAtK` empty-gold → 0, never NaN).
 */
export function communityReportHitRate(cases: readonly CommunityHitCase[]): number {
  const global = cases.filter((c) => c.stratum === 'global_sensemaking');
  if (global.length === 0) return 0;
  const hits = global.filter((c) => isCommunityHit(c.retrieved)).length;
  return hits / global.length;
}
