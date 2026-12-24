/**
 * Prompt builder — composes system + user messages for the LLM.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T2.2 + blueprint Q8:
 *  - System prompt instructs the LLM to cite chunks using `[shortId]`
 *    markers verbatim. Example marker in the prompt itself helps the
 *    model lock onto the format.
 *  - User content includes formatted context chunks (via T2.1
 *    `formatChunksForPrompt`) + the question.
 *  - When the chunk list is empty, the user content reduces to the bare
 *    question — system prompt's "I cannot answer based on the provided
 *    context." fallback handles this gracefully.
 *  - Returns `shortIdMap` for downstream `extractCitations` (T2.1) call
 *    in answer.ts (T3.4).
 */

import type { ScoredChunk } from 'looprag-contract/chunk';

import type { Message } from '../../llm-providers/types.js';

import { formatChunksForPrompt, type FormattedChunks } from './citations.js';

/** The sentence the model is told to reply with when the context has no answer. */
export const REFUSAL_ANSWER = 'I cannot answer based on the provided context.';

const SYSTEM_PROMPT = `You are a precise assistant. Answer the user question using ONLY the provided context.
Each context chunk is prefixed with a marker like [abc1234]. When you reference information from a chunk, include the corresponding [marker] verbatim in your response.
If the context does not contain the answer, reply exactly: "${REFUSAL_ANSWER}"`;

export interface BuildMessagesResult {
  messages: Message[];
  shortIdMap: FormattedChunks['shortIdMap'];
}

export function buildMessages(
  question: string,
  chunks: ScoredChunk[],
): BuildMessagesResult {
  const formatted = formatChunksForPrompt(chunks);
  const userContent =
    chunks.length === 0
      ? question
      : `Context:\n${formatted.text}\n\nQuestion: ${question}`;
  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    shortIdMap: formatted.shortIdMap,
  };
}
