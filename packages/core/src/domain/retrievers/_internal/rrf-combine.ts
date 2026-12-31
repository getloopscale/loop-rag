import type { ScoredChunk } from 'looprag-contract/chunk';

const RRF_K = 60;

/**
 * Reciprocal Rank Fusion: combines two ranked lists into one.
 * score = 1/(k + rank_in_list_A) + 1/(k + rank_in_list_B)
 * Chunks appearing in only one list get only one term.
 */
export function rrfCombine(
  vectorResults: ScoredChunk[],
  keywordResults: ScoredChunk[],
): ScoredChunk[] {
  const scores = new Map<string, { chunk: ScoredChunk; rrfScore: number }>();

  for (let i = 0; i < vectorResults.length; i++) {
    const chunk = vectorResults[i]!;
    scores.set(chunk.id, {
      chunk,
      rrfScore: 1 / (RRF_K + i),
    });
  }

  for (let i = 0; i < keywordResults.length; i++) {
    const chunk = keywordResults[i]!;
    const existing = scores.get(chunk.id);
    if (existing !== undefined) {
      existing.rrfScore += 1 / (RRF_K + i);
    } else {
      scores.set(chunk.id, {
        chunk,
        rrfScore: 1 / (RRF_K + i),
      });
    }
  }

  return Array.from(scores.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map(({ chunk, rrfScore }) => ({ ...chunk, score: rrfScore }));
}
