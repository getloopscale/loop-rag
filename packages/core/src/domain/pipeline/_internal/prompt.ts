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
import type { EvidenceTrial } from '../types.js';

import { formatChunksForPrompt, type FormattedChunks, hasOrigin, promptLayout } from './citations.js';
import { EVIDENCE_PROMPT } from './evidence.js';
import { STANDALONE_PROMPT } from './standalone-question.js';

/** The sentence the model is told to reply with when the context has no answer. */
export const REFUSAL_ANSWER = 'I cannot answer based on the provided context.';

/**
 * Each sentence here was measured with `eval:answers`, and a small change moves the scores a lot.
 * Without "Write the rule", a question that needs a rule applied to a case is refused or answered
 * wrong. Without "A commonly known fact", a rule about the European Union does not answer a question
 * about Switzerland, because the passage does not say that it is outside. Asking for running text
 * instead of labels made answers drop their citations. Measure a new wording with
 * `LOOPRAG_EVAL_SYSTEM_PROMPT` before changing it.
 *
 * The customers are of any trade, so a rule here holds for any document. One that explains a single
 * kind of document, such as a contract, makes a test pass and helps nobody else.
 */
const SYSTEM_PROMPT = `You answer questions from the passages in the context, and from nothing else. Each passage starts with a marker like [abc1234], followed by the document and the section it comes from in parentheses.

First decide whether the passages answer the question.
- A passage has to be about what the question asks: the same action, person, place, product and period. How to return an order does not tell how to repair one.
- When the context has two names that differ in one letter or one accent, they are two different things, and only the one written as in the question counts.
- The answer may take several passages. One says which machine a site has, and another says what that machine can do.
- A rule answers a question about a case that it covers, also when the case has numbers or dates of its own.
- If the context does not answer the question, your whole reply is this sentence, in English, with nothing before or after it: "${REFUSAL_ANSWER}"

Then write the answer in the language of the question.
- End each sentence with the marker of the passage it relies on, alone in square brackets, also when the sentence calculates with numbers of the passage or draws a conclusion from it.
- Give all that the passages say about what was asked: each number, name, condition, step and exception, and each item of a list. For opening hours or another period, give both the start and the end. Leave out the rest.
- For a case, write the rule that applies, with its numbers, then compare the case with it, and give the conclusion last. A commonly known fact may complete the comparison, but never replace a rule, a number or a name that the context does not have.
- When the rule itself is the answer, write it as the passage does, with the place it is for or the date it applies from, and stop there.
- Put a calculation in one sentence. When you compare, name both sides, as in "A took longer than B", and do not call one the longest or the largest of all.`;

/** For the trial `origins`, when a passage shows where it comes from. Without that, the prompt is the one of today. */
export const DISAGREEING_RULE =
  '- When two passages disagree about the same thing, answer with the one that changed last, or with the one before it when the question asks how it was earlier. Say which document that is by its date, as in "According to the document of <date>, ...". That is not the date from which a rule applies, so never write that it applies since then. Without both dates, give the two and say that they disagree.';

/** Identifies the prompts, so that a cached answer is not served after one of them changes. */
export const ANSWER_PROMPT_ID = createHash('sha256').update(STANDALONE_PROMPT + EVIDENCE_PROMPT + SYSTEM_PROMPT).digest('hex').slice(0, 12);

export interface BuildMessagesResult {
  messages: Message[];
  shortIdMap: FormattedChunks['shortIdMap'];
}

export function buildMessages(
  question: string,
  chunks: ScoredChunk[],
  trials?: ReadonlySet<EvidenceTrial>,
): BuildMessagesResult {
  const layout = promptLayout(trials);
  const formatted = formatChunksForPrompt(chunks, layout);
  const userContent = `Context:\n${formatted.text}\n\nQuestion: ${question}`;
  return {
    messages: [
      { role: 'system', content: layout.showOrigins === true && chunks.some(hasOrigin) ? `${SYSTEM_PROMPT}\n${DISAGREEING_RULE}` : SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    shortIdMap: formatted.shortIdMap,
  };
}
