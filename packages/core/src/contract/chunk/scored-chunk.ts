import { z } from 'zod';

import { ChunkMetadataSchema, LinkSchema } from './chunk-metadata.js';
import { ChunkIdSchema } from './chunk.js';

/**
 * ScoredChunk — verbatim from the reference shape (D4 cross-ref).
 * Returned by POST /retrievals with score + document context + links.
 */
export const ScoredChunkSchema = z.object({
  id: ChunkIdSchema,
  text: z.string(),
  score: z.number(),
  rerank_score: z.number().optional(),
  index: z.number().int().min(-1),
  metadata: ChunkMetadataSchema.default({}),
  document_id: z.string(),
  document_name: z.string(),
  document_metadata: z.record(z.string(), z.unknown()).default({}),
  links: z.record(z.string(), LinkSchema).default({}),
});
export type ScoredChunk = z.infer<typeof ScoredChunkSchema>;
