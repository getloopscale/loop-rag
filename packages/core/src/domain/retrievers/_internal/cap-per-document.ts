/**
 * M10 (ADR D2) — per-document result cap. A theo-rag-original hard cap: no
 * reference implementation (llama-index / r2r) ships one; llama-index only has
 * MMR (soft diversity). See
 * `.claude/knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md`.
 *
 * Semantics (llama-index node-postprocessor style — the cap REDUCES the set,
 * it never re-queries): keep at most `maxPerDoc` chunks per `document_id`,
 * preserving the incoming score order. Applied AFTER recency re-weighting and
 * on the retrieved candidate set (not a re-query). When `maxPerDoc` exceeds the
 * available chunks for every document, this is a no-op.
 */

import type { ScoredChunk } from '../../../contract/chunk/scored-chunk.js';

/**
 * Cap the number of chunks any single document contributes.
 *
 * @param chunks   candidate chunks, assumed already ordered by descending score
 * @param maxPerDoc positive integer — max chunks kept per `document_id`
 * @returns a new array (input not mutated) with each document appearing at most
 *          `maxPerDoc` times, order preserved.
 */
export function capChunksPerDocument(
  chunks: readonly ScoredChunk[],
  maxPerDoc: number,
): ScoredChunk[] {
  const perDocCount = new Map<string, number>();
  const out: ScoredChunk[] = [];
  for (const chunk of chunks) {
    const seen = perDocCount.get(chunk.document_id) ?? 0;
    if (seen < maxPerDoc) {
      out.push(chunk);
      perDocCount.set(chunk.document_id, seen + 1);
    }
  }
  return out;
}
