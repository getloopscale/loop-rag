import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';
import { ScoredChunkSchema } from '../chunk/scored-chunk.js';

import { CitationSchema } from './citation.js';

export const AnswerIdSchema = IdSchema('ans');

export const AnswerStatusSchema = z.enum([
  'pending',
  'in_progress',
  'completed',
  'failed',
]);
export type AnswerStatus = z.infer<typeof AnswerStatusSchema>;

export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

/**
 * Answer entity (RAG vendor /responses renamed per D6). When status != completed,
 * answer is null.
 */
export const AnswerSchema = z.object({
  id: AnswerIdSchema,
  status: AnswerStatusSchema,
  answer: z.string().nullable(),
  citations: z.array(CitationSchema).default([]),
  retrieved_chunks: z.array(ScoredChunkSchema).optional(),
  confidence: ConfidenceSchema.optional(),
  trace_id: z.string().min(1),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Answer = z.infer<typeof AnswerSchema>;
