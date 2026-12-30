import { describe, expect, it } from 'vitest';
import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { RetrievalRequestSchema } from '../../src/server/handlers/retrievals.js';
import { AnswerRequestSchema } from '../../src/server/handlers/_internal/answer-request.js';

/**
 * M10 (T4.1) — HTTP ↔ library retrieval knob-set parity (the M4 filter-parity
 * pattern). The HTTP `/v1/retrievals` request MUST accept exactly the library
 * `RetrieveParams` retrieval-tuning knobs, so a knob added to the library but
 * not the HTTP schema (or vice-versa) is caught here instead of silently
 * drifting. `workspaceId` is internal-only (set from the Principal, never the
 * body); `collection`↔`collection_id` is a naming convention difference; both
 * are excluded from the tuning-knob set.
 */

const INTERNAL_OR_STRUCTURAL = new Set(['query', 'workspaceId', 'collection', 'collection_id', 'collection_ids', 'previous_turns']);
// HTTP-only post-retrieve knob (reranking is applied in the handler, not the
// library retriever contract) — excluded from the retriever-tuning parity set.
const HTTP_ONLY = new Set(['rerank_top_n']);

function tuningKnobs(shape: Record<string, unknown>, extraExclude: Set<string>): string[] {
  return Object.keys(shape)
    .filter((k) => !INTERNAL_OR_STRUCTURAL.has(k) && !extraExclude.has(k))
    .sort();
}

describe('retrieval knob-set parity (M10 T4.1)', () => {
  it('test_http_retrieval_knob_set_equals_library_retrieve_params_minus_internal', () => {
    const libKnobs = tuningKnobs(RetrieveParamsSchema.shape, new Set());
    const httpKnobs = tuningKnobs(RetrievalRequestSchema.shape, HTTP_ONLY);
    expect(httpKnobs).toEqual(libKnobs);
    // The two M10 knobs are in the parity set (guards against future drift).
    expect(libKnobs).toContain('recency_bias');
    expect(libKnobs).toContain('max_chunks_per_document');
  });

  it('test_answers_accepts_recency_bias_and_max_chunks_identically', () => {
    const answerKnobs = new Set(Object.keys(AnswerRequestSchema.shape));
    expect(answerKnobs.has('recency_bias')).toBe(true);
    expect(answerKnobs.has('max_chunks_per_document')).toBe(true);
    // Both endpoints parse the two knobs with the same acceptance.
    for (const body of [
      { query: 'q', collection_id: 'c', recency_bias: true, max_chunks_per_document: 3 },
    ]) {
      expect(RetrievalRequestSchema.safeParse(body).success).toBe(true);
    }
    expect(
      AnswerRequestSchema.safeParse({
        question: 'q',
        collection_id: 'c',
        recency_bias: true,
        max_chunks_per_document: 3,
      }).success,
    ).toBe(true);
  });
});
