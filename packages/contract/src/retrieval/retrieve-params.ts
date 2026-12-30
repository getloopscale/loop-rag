import { z } from 'zod';

import { MetadataFilterSchema } from './metadata-filter.js';
import { RetrievalStrategySchema } from './strategy.js';

/**
 * POST /retrievals request body. EC-3: query min(1), max 8192. EC-9: top_k max 100.
 * Strict mode rejects partition (must use `collection` per D3).
 *
 * F#3 (code review 2026-06-13) — capability note: `rerank`, `recency_bias` and
 * `max_chunks_per_document` are accepted by this schema but DEFERRED in the
 * default vector retriever (EC-4): it fail-fasts with `RetrieverError('... not
 * implemented')`. `rerank` is honored at the pipeline level (`deps.reranker`);
 * `strategy != 'vector'` requires the hybrid retriever. `recency_bias` and
 * `max_chunks_per_document` have no shipped implementation yet (R2.1/R2.2).
 * The fields remain in the schema for forward-compat; do not assume the
 * default retriever honors them.
 */
export const RetrieveParamsSchema = z
  .object({
    query: z.string().min(1).max(8192),
    top_k: z.number().int().min(0).max(100).default(8),
    filter: MetadataFilterSchema.optional(),
    rerank: z.boolean().default(false),
    max_chunks_per_document: z.number().int().min(1).max(100).optional(),
    recency_bias: z.boolean().default(false),
    /** One collection, or several. Absent: every one of the workspace. */
    collection: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
    /**
     * issue #61 — tenant isolation 2nd layer. INTERNAL retriever input only (this
     * schema is NOT the HTTP request body — that is `RetrievalRequestSchema` in the
     * retrievals handler). The API layer sets this from the resolved Principal, never
     * from the client body (invariant #3). Optional so raw single-tenant lib use is
     * unaffected (mirrors `collection`). When present, retrievers add
     * `AND c.workspace_id = $ws` to the chunk SELECT.
     */
    workspaceId: z.string().min(1).optional(),
    strategy: RetrievalStrategySchema.default('vector'),
  })
  .strict();
export type RetrieveParams = z.infer<typeof RetrieveParamsSchema>;
