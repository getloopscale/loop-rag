/**
 * Prompt builder — composes system + user messages for the LLM.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T2.2 + blueprint Q8:
 *  - System prompt instructs the LLM to cite chunks using `[shortId]`
 *    markers verbatim. Example marker in the prompt itself helps the
 *    model lock onto the format.
 *  - User content includes formatted context chunks (via T2.1
 *    `formatChunksForPrompt`) + the question.
 *  - It needs at least one chunk: without evidence there is no call to the
 *    model (see `refusal.ts`).
 *  - Returns `shortIdMap` for downstream `extractCitations` (T2.1) call
 *    in answer.ts (T3.4).
 */

import { createHash } from 'node:crypto';

import type { ScoredChunk } from 'looprag-contract/chunk';

import type { Message } from '../../llm-providers/types.js';

import { formatChunksForPrompt, type FormattedChunks } from './citations.js';
import { EVIDENCE_PROMPT } from './evidence.js';

/** The sentence the model is told to reply with when the context has no answer. */
export const REFUSAL_ANSWER = 'I cannot answer based on the provided context.';

/**
 * Each sentence here was measured with `eval:answers`, and a small change moves the scores a lot.
 * Without "Write the rule", a question that needs a rule applied to a case is refused or answered
 * wrong. Without "A commonly known fact", a rule about the European Union does not answer a question
 * about Switzerland, because the passage does not say that it is outside. Asking for running text
 * instead of labels made answers drop their citations. Measure a new wording with
 * `LOOPRAG_EVAL_SYSTEM_PROMPT` before changing it.
 */
const SYSTEM_PROMPT = `You answer questions from the provided context and from nothing else.
Each passage of the context starts with a marker like [abc1234], followed by the document and the section it comes from in parentheses. End each sentence with the marker of the passage it relies on, alone in square brackets, also when the sentence calculates with numbers of the passage or draws a conclusion from it.
The question may describe a case, with numbers or dates of its own, that a rule in the context covers. Write the rule that applies, with its numbers, then compare the case with it, and give the conclusion last. A commonly known fact may complete the comparison, but never replace a rule, a number or a name that the context does not have.
Write in the language of the question. Leave out what the question does not ask about. About what it does ask, give all that the passages say: each number, name, condition, step and exception, and each item of a list. For opening hours or another period, give both the start and the end. When a rule is itself the answer, write it as the passage does, with the place it is for or the date it applies from, and stop there, without saying again what follows from it. In an agreement about a service at someone's site, the one who has the site is the customer, and the other party is the supplier, who does the work. Put a calculation in one sentence. When you compare, name what you compare, as in "A took longer than B", and do not call one the longest or the largest of all.
When the context has two names that differ in one letter or one accent, those are two different things. What it says about one never answers a question about the other.
Before you answer, compare the passage with the question: it must be about the same action, and about the same person, place, product and period. What the context says about something similar is not an answer, as when the question asks how to repair an order and the passage says how to return one.
If the context does not answer the question, your whole reply is this sentence, in English, with nothing before or after it: "${REFUSAL_ANSWER}"`;

/** Identifies the prompts, so that a cached answer is not served after one of them changes. */
export const ANSWER_PROMPT_ID = createHash('sha256').update(EVIDENCE_PROMPT + SYSTEM_PROMPT).digest('hex').slice(0, 12);

export interface BuildMessagesResult {
  messages: Message[];
  shortIdMap: FormattedChunks['shortIdMap'];
}

export function buildMessages(
  question: string,
  chunks: ScoredChunk[],
): BuildMessagesResult {
  const formatted = formatChunksForPrompt(chunks);
  const userContent = `Context:\n${formatted.text}\n\nQuestion: ${question}`;
  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    shortIdMap: formatted.shortIdMap,
  };
}
