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
  const pool = { query: () => Promise.resolve({ rows: [] }) };
  return { deps: { retriever, llmProvider, pool } as unknown as PipelineDeps, asked, searched };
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

describe('the evidence of an answer', () => {
  it('is only the passages that the model chose', async () => {
    const { deps, asked } = setUp('USE: [lark001]', 'Lark has 39. [lark001]');
    deps.retriever.retrieve = () => Promise.resolve([WREN, LARK]);

    const answer = await answerImpl(deps, 'How many cars fit at Lark?');

    expect(asked[0]![1]!.content).toContain(WREN.text);
    expect(asked[1]![1]!.content).not.toContain(WREN.text);
    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id]);
  });

  it('includes what a further search found', async () => {
    const { deps, asked, searched } = setUp('USE: lark001\nSEARCH: cars at Wren', 'USE: lark001 wren001', ANSWER);

    const answer = await answerImpl(deps, QUESTION);

    expect(searched).toEqual([QUESTION, 'cars at Wren']);
    expect(asked[2]![1]!.content).toContain(LARK.text);
    expect(asked[2]![1]!.content).toContain(WREN.text);
    expect(answer.answer).toBe(ANSWER);
    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id, WREN.id]);
    expect(answer.citations?.map((citation) => citation.chunk_id)).toEqual([WREN.id]);
    expect(answer.usage?.total_tokens).toBe(33);
  });

  it('searches further in the way that the caller asks for, and first in the way of the question', async () => {
    const { deps } = setUp('USE: lark001\nSEARCH: incident 9180', 'USE: lark001', ANSWER);
    const strategies: unknown[] = [];
    deps.retriever.retrieve = ({ strategy }) => {
      strategies.push(strategy);
      return Promise.resolve([LARK]);
    };

    await answerImpl(deps, QUESTION, { further_strategy: 'hybrid' });

    expect(strategies).toEqual(['vector', 'hybrid']);
  });

  it('is searched for once more with the words of the question when the model finds none and asks for nothing', async () => {
    const { deps, asked } = setUp('USE: none', 'USE: wren001', ANSWER);
    const strategies: unknown[] = [];
    deps.retriever.retrieve = ({ strategy }) => {
      strategies.push(strategy);
      return Promise.resolve(strategy === 'hybrid' ? [WREN] : [LARK]);
    };

    const answer = await answerImpl(deps, QUESTION, { further_strategy: 'hybrid' });

    expect(strategies).toEqual(['vector', 'hybrid']);
    expect(asked[1]![1]!.content).toContain(WREN.text);
    expect(answer.answer).toBe(ANSWER);
  });

  it('comes from a much larger search when the question is about all of something', async () => {
    const { deps, asked } = setUp('USE: lark001\nALL: cars', 'USE: lark001 wren001', ANSWER);
    const sizes: unknown[] = [];
    deps.retriever.retrieve = ({ query, top_k }) => {
      sizes.push([query, top_k]);
      return Promise.resolve(top_k === 50 ? [LARK, WREN] : [LARK]);
    };

    await answerImpl(deps, QUESTION);

    expect(sizes).toEqual([[QUESTION, 5], ['cars', 50]]);
    expect(asked[0]![1]!.content).not.toContain('already made');
    expect(asked[1]![1]!.content).toContain('ALL already made: cars');
    expect(asked[2]![1]!.content).toContain(WREN.text);
  });

  it('comes from further searches that are never smaller than the one of the caller', async () => {
    for (const [top_k, further] of [[3, 10], [20, 20]] as const) {
      const { deps } = setUp('USE: lark001\nSEARCH: cars at Wren', 'USE: lark001', ANSWER);
      const sizes: unknown[] = [];
      deps.retriever.retrieve = (search) => {
        sizes.push(search.top_k);
        return Promise.resolve([LARK]);
      };

      await answerImpl(deps, QUESTION, { top_k });

      expect(sizes).toEqual([top_k, further]);
    }
  });

  it('is the same for a streamed answer, which shows nothing of the choice', async () => {
    const { deps } = setUp('USE: lark001\nSEARCH: cars at Wren', 'USE: wren001', ANSWER);

    const { text, last } = await streamed(deps, QUESTION);

    expect(text).toBe(ANSWER);
    expect(last[0]).toMatchObject({ citations: [{ chunk_id: WREN.id }], retrieved_chunks: [{ id: LARK.id }, { id: WREN.id }] });
    expect(last[1]).toMatchObject({ type: 'done', outcome: 'answered' });
  });

  it('is what the first search found when the model chooses nothing, or replies in another form', async () => {
    for (const reply of ['USE: none', 'USE: none\nSEARCH: cars at Lark', 'SEARCH:', 'I like cars.', 'USE: unknown1']) {
      const { deps, asked } = setUp(reply, REFUSAL_ANSWER);

      const answer = await answerImpl(deps, QUESTION);

      expect(answer.outcome).toBe('no_evidence');
      expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id]);
      expect(asked).toHaveLength(2);
    }
  });

  it('has the rest of a chosen document', async () => {
    const more = { ...passage('lark002', 'Lark opens at 7.'), document_id: LARK.document_id };
    const { deps } = setUp('USE: lark001', 'At 7. [lark002]');
    deps.retriever.retrieve = () => Promise.resolve([WREN, more, LARK]);

    const answer = await answerImpl(deps, 'When does Lark open?');

    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([more.id, LARK.id]);
  });

  it('is everything that was found when the chosen passages do not have the answer', async () => {
    const both = () => Promise.resolve([LARK, WREN]);
    const whole = setUp('USE: lark001', REFUSAL_ANSWER, ANSWER);
    whole.deps.retriever.retrieve = both;
    const stream = setUp('USE: lark001', REFUSAL_ANSWER, ANSWER);
    stream.deps.retriever.retrieve = both;

    const answer = await answerImpl(whole.deps, QUESTION);
    const { text, last } = await streamed(stream.deps, QUESTION);

    expect(answer).toMatchObject({ answer: ANSWER, outcome: 'answered' });
    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id, WREN.id]);
    expect(text).toBe(ANSWER);
    expect(last[0]).toMatchObject({ retrieved_chunks: [{ id: LARK.id }, { id: WREN.id }] });
  });

  it('stops searching after two rounds, also when each one finds something', async () => {
    const { deps, asked, searched } = setUp('SEARCH: 1', 'SEARCH: 2', 'USE: found02\nSEARCH: 3', 'Done. [found02]');
    deps.retriever.retrieve = ({ query }) => {
      searched.push(query);
      return Promise.resolve([passage(`found0${query.slice(0, 1)}`, query)]);
    };

    const answer = await answerImpl(deps, 'q');

    expect(searched).toEqual(['q', '1', '2']);
    expect(asked).toHaveLength(4);
    expect(answer.answer).toBe('Done. [found02]');
  });

  it('runs at most three searches for one reply, and each of them once', async () => {
    const { deps, searched } = setUp('SEARCH: Wren\nSEARCH: Wren\nSEARCH: a\nSEARCH: b\nSEARCH: c', 'USE: wren001', ANSWER);

    await answerImpl(deps, QUESTION);

    expect(searched.slice(1)).toEqual(['Wren', 'a', 'b']);
  });

  it('has the passages next to a chosen one, which no search found', async () => {
    const { deps, asked } = setUp('USE: lark001', 'At 7. [lark002]');
    const near = passage('lark002', 'Lark opens at 7.');
    const calls: unknown[][] = [];
    deps.pool = {
      query: (_sql: string, values: unknown[]) => {
        calls.push(values);
        return Promise.resolve({ rows: [{ ...near, document_id: LARK.document_id, index: 1, media_track: null }] });
      },
    } as unknown as PipelineDeps['pool'];

    const answer = await answerImpl(deps, 'When does Lark open?', { workspaceId: 'ws_1', collection: 'col_1' });

    expect(calls[0]).toEqual(expect.arrayContaining([[LARK.document_id], [LARK.index], 'ws_1', 'col_1']));
    expect(asked[1]![1]!.content).toContain(near.text);
    expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id, near.id]);
    expect(answer.citations?.map((citation) => citation.chunk_id)).toEqual([near.id]);
  });

  it('has the passages next to those of the first search before a refusal', async () => {
    const { deps, asked } = setUp('USE: none', 'USE: none', 'At 7. [lark002]');
    const near = { ...passage('lark002', 'Lark opens at 7.'), document_id: LARK.document_id, index: 1, media_track: null };
    deps.pool = { query: () => Promise.resolve({ rows: [near] }) } as unknown as PipelineDeps['pool'];

    const answer = await answerImpl(deps, 'When does Lark open?');

    expect(asked.at(-1)![1]!.content).toContain(near.text);
    expect(answer.outcome).toBe('answered');
  });

  it('is checked against the question when the model did not choose it, and only then', async () => {
    const WRONG = 'Lark has room for 39 cars. [lark001]';
    const check = (same: string): string => `ASKED: bicycles\nGIVEN: cars\nSAME: ${same}`;
    const refused = { text: REFUSAL_ANSWER, outcome: 'no_evidence' };
    const kept = { text: WRONG, outcome: 'answered' };
    for (const [replies, expected] of [
      [['USE: none', WRONG, check('no')], refused],
      [['USE: none', WRONG, check('yes')], kept],
      [['USE: none', WRONG, 'I cannot tell.'], kept],
      [['USE: lark001', WRONG], kept],
    ] as const) {
      const whole = setUp(...replies);
      const stream = setUp(...replies);

      const answer = await answerImpl(whole.deps, 'How many bicycles fit at Lark?');
      const { text, last } = await streamed(stream.deps, 'How many bicycles fit at Lark?');

      expect({ text: answer.answer, outcome: answer.outcome }).toEqual(expected);
      expect(text).toBe(expected.text);
      expect(last[1]).toMatchObject({ outcome: expected.outcome });
      expect(whole.asked).toHaveLength(replies.length);
      expect(answer.usage?.total_tokens).toBe(11 * replies.length);
    }
  });

  it('is checked together with the answer after a refusal, with only the passages that the answer cites', async () => {
    const { deps, asked } = setUp('USE: lark001', REFUSAL_ANSWER, ANSWER, 'SAME: no');
    deps.retriever.retrieve = () => Promise.resolve([LARK, WREN]);

    const answer = await answerImpl(deps, QUESTION);

    expect(answer).toMatchObject({ answer: REFUSAL_ANSWER, outcome: 'no_evidence', citations: [] });
    expect(asked[3]![1]!.content).toContain(ANSWER);
    expect(asked[3]![1]!.content).toContain(WREN.text);
    expect(asked[3]![1]!.content).not.toContain(LARK.text);
  });
});
