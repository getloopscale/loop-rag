import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';

import { ChunkMetadataSchema } from './chunk-metadata.js';

export const ChunkIdSchema = IdSchema('chk');

/**
 * Chunk entity. `index` allows -1 for legacy pre-2024-09-18 chunks (upstream compatibility).
 */
export const ChunkSchema = z.object({
  id: ChunkIdSchema,
  document_id: z.string(),
  collection: z.string(),
  index: z.number().int().min(-1),
  text: z.string(),
  metadata: ChunkMetadataSchema.default({}),
  token_count: z.number().int().min(0).nullable().optional(),
  page_number: z.number().int().min(0).nullable().optional(),
  section_title: z.string().nullable().optional(),
  created_at: z.string().datetime(),
});
export type Chunk = z.infer<typeof ChunkSchema>;

/**
 * Chunk content returned by GET /documents/{id}/chunks/{cid}/content.
 * Supports text and binary streams (encoded as base64 when binary).
 */
export const ChunkContentSchema = z.object({
  chunk_id: ChunkIdSchema,
  content_type: z.string(),
  content: z.string(),
  encoding: z.enum(['utf-8', 'base64']).default('utf-8'),
});
export type ChunkContent = z.infer<typeof ChunkContentSchema>;
