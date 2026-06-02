import { z } from 'zod';

import { MetadataValueSchema } from '../_shared/metadata-value.js';

/**
 * Chunk metadata can carry any of the MetadataValue primitives.
 * Note: ChunkMetadata is NOT subject to the reserved-key list (unlike
 * MetadataRecord) — internal RAG vendor keys may appear here legitimately.
 */
export const ChunkMetadataSchema = z.record(z.string(), MetadataValueSchema);
export type ChunkMetadata = z.infer<typeof ChunkMetadataSchema>;

/**
 * Link object pointing back to a source location.
 */
export const LinkSchema = z.object({
  href: z.string(),
  type: z.string().optional(),
});
export type Link = z.infer<typeof LinkSchema>;
