import { z } from 'zod';

import { MetadataFilterSchema } from './metadata-filter.js';
import { RetrievalStrategySchema } from './strategy.js';

/**
 * POST /retrievals request body. EC-3: query min(1), max 8192. EC-9: top_k max 100.
 * Strict mode rejects partition (must use `collection` per D3).
 */
export const RetrieveParamsSchema = z
  .object({
    query: z.string().min(1).max(8192),
    top_k: z.number().int().min(0).max(100).default(8),
    filter: MetadataFilterSchema.optional(),
    rerank: z.boolean().default(false),
    max_chunks_per_document: z.number().int().min(1).max(100).optional(),
    recency_bias: z.boolean().default(false),
    collection: z.string().min(1).optional(),
    strategy: RetrievalStrategySchema.default('vector'),
  })
  .strict();
export type RetrieveParams = z.infer<typeof RetrieveParamsSchema>;
