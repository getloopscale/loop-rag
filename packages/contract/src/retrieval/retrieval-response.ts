import { z } from 'zod';

import { ScoredChunkSchema } from '../chunk/scored-chunk.js';

/**
 * POST /retrievals response. trace_id is LoopScaleRag-specific (PRD §18.3 observability).
 */
export const RetrievalResponseSchema = z.object({
  trace_id: z.string().min(1),
  results: z.array(ScoredChunkSchema),
});
export type RetrievalResponse = z.infer<typeof RetrievalResponseSchema>;
