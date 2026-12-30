/** A question that continues the one before it (#375). */
import type { ScoredChunk } from 'looprag-contract/chunk';
import { describe, expect, it } from 'vitest';

import type { LlmProvider, Message } from '../llm-providers/types.js';

import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import { EVIDENCE_PROMPT } from './_internal/evidence.js';
import { REFUSAL_ANSWER } from './_internal/prompt.js';
import { STANDALONE_PROMPT } from './_internal/standalone-question.js';
import type { AnswerDelta, PipelineDeps } from './types.js';

const SICK: ScoredChunk = {
  id: 'chk_aaaaaaaaaaaaaaaaasick001', text: 'Sick leave is 12 days a year.', score: 0.9, index: 0, metadata: {},
  document_id: 'doc_leave', document_name: 'leave.md', document_metadata: {}, links: {}, content_type: 'text',
};
const TURNS = [{ question: 'How many vacation days do I have?', answer: 'You have 30 days. [vaca001]' }];
const REWRITTEN = 'How many sick days do I have?';

/** A model that rewrites to `rewritten`, chooses the passage, and answers with `answer`. */
function setUp(rewritten: string, answer = 'You have 12 days. [sick001]') {
  const asked: Message[][] = [];
  const searched: string[] = [];
  const reply = (messages: Message[]): string => {
    asked.push(messages);
    if (messages[0]?.content === STANDALONE_PROMPT) return rewritten;
    return messages[0]?.content === EVIDENCE_PROMPT ? 'USE: sick001' : answer;
  };
  const llmProvider: LlmProvider = {
    generate: (messages) =>
      Promise.resolve({ text: reply(messages), finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 } }),
    async *generateStream(messages) {
      yield await Promise.resolve({ text: reply(messages) });
    },
  };
  const retriever = { retrieve: ({ query }: { query: string }) => (searched.push(query), Promise.resolve([SICK])) };
  const pool = { query: () => Promise.resolve({ rows: [] }) };
  return { deps: { retriever, llmProvider, pool } as unknown as PipelineDeps, asked, searched };
}

describe('a question that continues the previous one', () => {
  it('is searched, and answered, as one that stands on its own', async () => {
    const { deps, asked, searched } = setUp(REWRITTEN);
    const answer = await answerImpl(deps, 'and when I am sick?', { previous_turns: TURNS });
    expect(searched).toEqual([REWRITTEN]);
    expect(answer).toMatchObject({ outcome: 'answered', searched_question: REWRITTEN, citations: [{ document_id: 'doc_leave' }] });
    expect(answer.usage?.prompt_tokens).toBe(30);
    // The earlier answer is only seen by the call that rewrites, so nothing can be answered from it.
    const later = JSON.stringify(asked.slice(1));
    expect(later).toContain(REWRITTEN);
    expect(later).not.toContain('30 days');
  });

  it('is refused when the documents do not cover it, whatever the previous answer was', async () => {
    const { deps } = setUp('Do I have paid leave to adopt a dog?', REFUSAL_ANSWER);
    expect(await answerImpl(deps, 'and to adopt a dog?', { previous_turns: TURNS })).toMatchObject({
      outcome: 'no_evidence', citations: [], searched_question: 'Do I have paid leave to adopt a dog?',
    });
  });

  it('says in the last event of the stream what was searched', async () => {
    const { deps } = setUp(REWRITTEN);
    const events: AnswerDelta[] = [];
    for await (const event of answerStreamImpl(deps, 'and when I am sick?', { previous_turns: TURNS })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'done', searched_question: REWRITTEN });
  });

  it.each([['nothing', '  '], ['a text and not a question', 'word '.repeat(2_000)]])('keeps the words of the person when the model gives %s', async (_, reply) => {
    const { deps, searched } = setUp(reply);
    await answerImpl(deps, 'and when I am sick?', { previous_turns: TURNS });
    expect(searched).toEqual(['and when I am sick?']);
  });

  it('shows the model the last turns only, and the start of a long answer', async () => {
    const { deps, asked } = setUp(REWRITTEN);
    const turns = Array.from({ length: 12 }, (_, n) => ({ question: `question number ${String(n)};`, answer: 'x'.repeat(30_000) }));
    await answerImpl(deps, 'and when I am sick?', { previous_turns: turns });
    const shown = asked[0]?.[1]?.content ?? '';
    expect(shown).toContain('question number 11;');
    expect(shown).not.toContain('question number 5;');
    expect(shown.length).toBeLessThan(12_000);
  });

  it('costs no call without earlier turns', async () => {
    const { deps, asked } = setUp(REWRITTEN);
    const answer = await answerImpl(deps, REWRITTEN);
    expect(asked).toHaveLength(2);
    expect(answer).not.toHaveProperty('searched_question');
  });
});
