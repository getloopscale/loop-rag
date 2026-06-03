import { z } from 'zod';

/**
 * Retrieval strategy. the upstream API picks implicitly; LoopScaleRag exposes the choice
 * (PRD §RF-011). EC-26 caveat: 'hybrid' is schema-only in this slice.
 */
export const RetrievalStrategySchema = z.enum(['vector', 'keyword', 'hybrid']);
export type RetrievalStrategy = z.infer<typeof RetrievalStrategySchema>;
