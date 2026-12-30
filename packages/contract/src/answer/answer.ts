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

/**
 * `no_evidence`: the documents have no answer to the question. `answer` then has a sentence that says
 * so, in the language of the question, and `retrieved_chunks` the closest passages, if any.
 */
export const AnswerOutcomeSchema = z.enum(['answered', 'no_evidence']);
export type AnswerOutcome = z.infer<typeof AnswerOutcomeSchema>;

export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

/** Token usage ledger (M5) — surfaced from `LlmResponse.usage` (snake_case for
 * API consistency). Optional: present only when the provider returned usage. */
export const AnswerUsageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
});
export type AnswerUsage = z.infer<typeof AnswerUsageSchema>;

/** A question that was asked before, and what it got. */
export const PreviousTurnSchema = z
  .object({ question: z.string().min(1).max(8192), answer: z.string().max(32_768) })
  .strict();
export type PreviousTurn = z.infer<typeof PreviousTurnSchema>;

/**
 * Answer entity (upstream /responses renamed per D6). When status != completed,
 * answer is null.
 */
export const AnswerSchema = z.object({
  id: AnswerIdSchema,
  status: AnswerStatusSchema,
  answer: z.string().nullable(),
  /** Absent in the answers of a server older than this field. */
  outcome: AnswerOutcomeSchema.optional(),
  /** Whether the answer cites at least one passage. False: nothing in the documents was shown to support it. */
  has_sources: z.boolean().optional(),
  /** The question that was searched, when the request had `previous_turns`. */
  searched_question: z.string().optional(),
  /** The collections that were searched. */
  collection_ids: z.array(z.string()).optional(),
  citations: z.array(CitationSchema).default([]),
  retrieved_chunks: z.array(ScoredChunkSchema).optional(),
  confidence: ConfidenceSchema.optional(),
  usage: AnswerUsageSchema.optional(),
  trace_id: z.string().min(1),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Answer = z.infer<typeof AnswerSchema>;
