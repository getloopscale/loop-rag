import { z } from 'zod';

import { MetadataFilterSchema } from '../retrieval/metadata-filter.js';
import { RetrievalStrategySchema } from '../retrieval/strategy.js';

/**
 * POST /answers — generation with citations (D6 — renamed from /responses).
 * EC-7: `model` has NO default (consumer specifies). No RAG vendor-branded fallback.
 */
export const CreateAnswerParamsSchema = z
  .object({
    query: z.string().min(1).max(8192),
    model: z.string().min(1),
    collection: z.string().min(1).optional(),
    retrieve: z
      .object({
        top_k: z.number().int().min(0).max(100).default(8),
        filter: MetadataFilterSchema.optional(),
        rerank: z.boolean().default(false),
        max_chunks_per_document: z.number().int().min(1).max(100).optional(),
        strategy: RetrievalStrategySchema.default('vector'),
      })
      .strict()
      .optional(),
    include_citations: z.boolean().default(true),
    stream: z.boolean().default(false),
  })
  .strict();
export type CreateAnswerParams = z.infer<typeof CreateAnswerParamsSchema>;
