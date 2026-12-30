import type { RetrieveParams } from 'looprag-contract/retrieval';

const FANOUT = 5;
const MAX_CANDIDATES = 200;

/**
 * How many passages to read before the recency bias and the limit for each document are applied. With
 * `top_k` alone, the bias could only reorder the winners, and the limit could only shorten the list.
 */
export function candidateLimit(params: Pick<RetrieveParams, 'top_k' | 'recency_bias' | 'max_chunks_per_document'>): number {
  return params.recency_bias || params.max_chunks_per_document != null
    ? Math.min(params.top_k * FANOUT, MAX_CANDIDATES)
    : params.top_k;
}
