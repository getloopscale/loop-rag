import { z } from 'zod';

/**
 * Document processing mode. verbatim from the reference plus EC-23 caveat:
 * MVP only delivers `fast` (unpdf limitation in CLAUDE.md); schema accepts
 * all values for forward compat.
 */
export const TextualModeSchema = z.enum(['hi_res', 'fast', 'agentic_ocr']);
export type TextualMode = z.infer<typeof TextualModeSchema>;

export const VideoModeSchema = z.enum(['audio_only', 'video_only', 'audio_video']);
export type VideoMode = z.infer<typeof VideoModeSchema>;

export const MediaModeParamSchema = z
  .object({
    static: TextualModeSchema.optional(),
    audio: z.boolean().optional(),
    video: VideoModeSchema.optional(),
  })
  .strict();
export type MediaModeParam = z.infer<typeof MediaModeParamSchema>;

/**
 * EC-18: reject string form mixed with object form (the field is either
 * the string `mode` OR the object `MediaModeParam`, never both, never an
 * object containing `mode`).
 */
export const ModeSchema = z.union([TextualModeSchema, MediaModeParamSchema]);
export type Mode = z.infer<typeof ModeSchema>;
