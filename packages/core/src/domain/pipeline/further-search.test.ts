import type { ScoredChunk } from 'looprag-contract/chunk';
import { describe, expect, it } from 'vitest';

import type { LlmProvider, Message } from '../llm-providers/types.js';

import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import { REFUSAL_ANSWER } from './_internal/prompt.js';
import type { AnswerDelta, PipelineDeps } from './types.js';

const passage = (id: string, text: string): ScoredChunk => ({
  id: `chk_${id.padStart(24, 'a')}`,
  text,
  score: 0.9,
  index: 0,
  metadata: {},
  document_id: `doc_${id}`,
  document_name: `${id}.md`,
  document_metadata: {},
  links: {},
  content_type: 'text',
});

const LARK = passage('lark001', 'Lark has room for 39 cars.');
const WREN = passage('wren001', 'Wren has room for 65 cars.');

/** A model that gives these replies in order, and passages that answer to words of the search. */
function setUp(...replies: string[]): { deps: PipelineDeps; asked: Message[][]; searched: string[] } {
  const asked: Message[][] = [];
  const searched: string[] = [];
  const next = (messages: Message[]): string => {
    asked.push(messages);
    return replies[asked.length - 1] ?? 'no reply was planned';
  };
  const llmProvider: LlmProvider = {
    generate: (messages) =>
      Promise.resolve({
        text: next(messages),
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 },
      }),
    async *generateStream(messages) {
      for (const letter of next(messages)) yield await Promise.resolve({ text: letter });
    },
  };
  const retriever = {
    retrieve: ({ query }: { query: string }) => {
      searched.push(query);
      return Promise.resolve(query.includes('Wren') ? [WREN] : [LARK]);
    },
  };
  return { deps: { retriever, llmProvider } as unknown as PipelineDeps, asked, searched };
}

async function streamed(deps: PipelineDeps, question: string): Promise<{ text: string; last: AnswerDelta[] }> {
  const events: AnswerDelta[] = [];
  for await (const event of answerStreamImpl(deps, question)) events.push(event);
  return {
    text: events.map((event) => (event.type === 'delta' ? event.text : '')).join(''),
    last: events.filter((event) => event.type !== 'delta'),
  };
}

const QUESTION = 'Which site has room for more cars?';
const ANSWER = 'Wren has more, with 65 cars. [wren001]';

describe('an answer that needs another search', () => {
  it('searches for what is missing, and answers with the passages of both searches', async () => {
    const { deps, asked, searched } = setUp('SEARCH: cars at Wren', ANSWER);

    const answer = await answerImpl(deps, QUESTION);

    expect(searched).toEqual([QUESTION, 'cars at Wren']);
    expect(asked[1]![1]!.content).toContain(LARK.text);
    expect(asked[1]![1]!.content).toContain(WREN.text);
    expect(answer.answer).toBe(ANSWER);
    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id, WREN.id]);
    expect(answer.citations?.map((citation) => citation.chunk_id)).toEqual([WREN.id]);
    expect(answer.usage?.total_tokens).toBe(22);
  });

  it('shows the reader nothing of the search while it streams', async () => {
    const { deps } = setUp('SEARCH: cars at Wren', ANSWER);

    const { text, last } = await streamed(deps, QUESTION);

    expect(text).toBe(ANSWER);
    expect(last[0]).toMatchObject({ citations: [{ chunk_id: WREN.id }], retrieved_chunks: [{ id: LARK.id }, { id: WREN.id }] });
    expect(last[1]).toMatchObject({ type: 'done', outcome: 'answered' });
  });

  it('asks for the final answer when a search brings nothing new', async () => {
    for (const reply of ['SEARCH: cars at Lark', 'SEARCH:']) {
      const whole = setUp(reply, REFUSAL_ANSWER);
      expect((await answerImpl(whole.deps, QUESTION)).outcome).toBe('no_evidence');
      expect(whole.asked).toHaveLength(2);
      expect(whole.asked[1]![0]!.content).not.toContain('SEARCH');

      const stream = setUp(reply, REFUSAL_ANSWER);
      expect((await streamed(stream.deps, QUESTION)).text).toBe(REFUSAL_ANSWER);
      expect(stream.asked).toHaveLength(2);
    }
  });

  it('stops asking after two rounds, also when each one finds something', async () => {
    const third = passage('crow001', 'Crow has no car park.');
    for (const run of [
      async (deps: PipelineDeps) => (await answerImpl(deps, QUESTION)).answer,
      async (deps: PipelineDeps) => (await streamed(deps, QUESTION)).text,
    ]) {
      const { deps, asked } = setUp('SEARCH: cars at Wren', 'SEARCH: cars at Crow', ANSWER);
      const { retrieve } = deps.retriever;
      deps.retriever.retrieve = (params) => (params.query.includes('Crow') ? Promise.resolve([third]) : retrieve(params));

      expect(await run(deps)).toBe(ANSWER);
      expect(asked.map((messages) => messages[0]!.content.includes('SEARCH:'))).toEqual([true, true, false]);
    }
  });

  it('runs at most three searches for one reply, and each of them once', async () => {
    const { deps, searched } = setUp('SEARCH: Wren\nSEARCH: Wren\nSEARCH: a\nSEARCH: b\nSEARCH: c', ANSWER);

    await answerImpl(deps, QUESTION);

    expect(searched.slice(1)).toEqual(['Wren', 'a', 'b']);
  });
});
