/**
 * Checks an answer that was not written from chosen passages.
 *
 * When the model chose no passage, or refused with the chosen ones, the answer is tried from all that
 * the searches found. Most of the wrong answers to questions that the documents do not answer came
 * from there: it gave how early to book a trip when the question was how early to register a visit.
 * A separate call compares the two, because the one that wrote the answer had been told to and did not.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

import type { GenerateOptions, LlmProvider } from '../../llm-providers/types.js';

import { extractCitations, formatChunksForPrompt } from './citations.js';
import type { Usage } from './evidence.js';

/** Like the prompt of the answer, a new wording has to be measured. See `prompt.ts`. */
export const CHECK_PROMPT = `You check whether an answer gives what a question asks for. You get the question, the answer, and the passages that the answer relies on.

Reply with these three lines and nothing else.
ASKED: what the question asks for, with the action, person, place, product and period that it names.
GIVEN: what the passages state, with the action, person, place, product and period that they name.
SAME: "yes" or "no".

Write "no" when the passages are about another action, person, place, product or period, also when the two are close. How to return an order is not how to repair one. Two names that differ in one letter or one accent are two different things.
Write "yes" when the words differ and the meaning is the same, when a general rule covers the case of the question, when the answer takes one fact from each of several passages, and when it gives a part of what was asked.`;

/** Whether the answer is about what was asked. A reply in another form does not take an answer away. */
export async function answersTheQuestion(
  llmProvider: LlmProvider,
  question: string,
  answer: string,
  passages: ScoredChunk[],
  shortIdMap: Map<string, ScoredChunk>,
  generateOpts: GenerateOptions,
): Promise<{ same: boolean; usage: Usage }> {
  const cited = new Set(extractCitations(answer, shortIdMap).map((citation) => citation.chunk_id));
  const relied = passages.filter((passage) => cited.has(passage.id));
  const { text } = formatChunksForPrompt(relied.length > 0 ? relied : passages);
  const reply = await llmProvider.generate(
    [
      { role: 'system', content: CHECK_PROMPT },
      { role: 'user', content: `Passages:\n${text}\n\nQuestion: ${question}\n\nAnswer: ${answer}` },
    ],
    generateOpts,
  );
  return { same: !/^\s*SAME:\W*no\b/imu.test(reply.text), usage: reply.usage };
}
