import { z } from 'zod';

import { ChunkMetadataSchema, LinkSchema } from './chunk-metadata.js';
import { ChunkIdSchema } from './chunk.js';
import { SamePassageSchema } from './same-passage.js';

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
  /** The other places of the text that the person can read, 100 at most. Absent when there is none. */
  also_in: z.array(SamePassageSchema).optional(),
  links: z.record(z.string(), LinkSchema).default({}),
  /**
   * M10 (ADR D3) — forward-compatible per-chunk content discriminator. Defaults
   * to `"text"` for today's text-only corpus; the M13/M14 multimodal milestones
   * populate `audio`/`image`/`table`/`video` by writing `metadata.content_type`.
   * A defaulted field keeps existing consumers backward-compatible.
   */
  content_type: z.string().default('text'),
  /**
   * ROADMAP-v2 M2 (#81) — per-chunk media track for video chunks (`audio` = transcript,
   * `visual` = sampled-frame OCR). Mirrors `content_type` as a promoted, filterable column
   * (`filter={media_track:{$eq:'visual'}}`). Nullable + optional (`nullish`) because only
   * video-derived chunks have a track: the retrievers always emit it (the track or `null`),
   * while synthesized chunks (web-search hits) omit it entirely (N/A).
   */
  media_track: z.enum(['audio', 'visual']).nullish(),
});
export type ScoredChunk = z.infer<typeof ScoredChunkSchema>;
