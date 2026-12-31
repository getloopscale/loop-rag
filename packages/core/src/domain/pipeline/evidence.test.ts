import type { ScoredChunk } from 'looprag-contract/chunk';
import { describe, expect, it } from 'vitest';

import type { LlmProvider, Message } from '../llm-providers/types.js';

import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import { JOINED_TOP_K } from './_internal/corrective-retrieve.js';
import { CLOSEST_CHARACTERS, DISAGREEING_CHOICE_RULE, FIRST_TOP_K, MAX_CHOSEN, MAX_CHOSEN_PER_DOCUMENT, PARTS_RULE } from './_internal/evidence.js';
import { DISAGREEING_RULE, PARTIAL_RULE, REFUSAL_ANSWER, RESULTS_RULE } from './_internal/prompt.js';
import type { AnswerDelta, AnswerOptions, PipelineDeps } from './types.js';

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

async function streamed(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): Promise<{ text: string; last: AnswerDelta[] }> {
  const events: AnswerDelta[] = [];
  for await (const event of answerStreamImpl(deps, question, opts)) events.push(event);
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

  describe('with a change that is being measured', () => {
    const [first, second, third] = [1, 2, 6].map((index) => ({ ...passage(`lark00${index}`, `Part ${index}.`), document_id: 'doc_lark', index }));

    it('joins the search by meaning with the one by words, and offers no more than its limit', async () => {
      const { deps, asked } = setUp('USE: wren001', 'Wren has 65. [wren001]');
      const searches: (string | undefined)[] = [];
      deps.retriever.retrieve = ({ strategy }) => {
        searches.push(strategy);
        const others = Array.from({ length: JOINED_TOP_K }, (_, n) => passage(`m${String(n).padStart(6, '0')}`, 'Other.'));
        return Promise.resolve(strategy === 'keyword' ? [WREN] : others);
      };

      const answer = await answerImpl({ ...deps, trials: new Set(['joined']) }, QUESTION);

      expect(searches).toEqual(['vector', 'keyword']);
      expect(asked[0]![1]!.content.match(/^\[/gmu)).toHaveLength(JOINED_TOP_K);
      expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([WREN.id]);
    });

    it.each([['partial', PARTIAL_RULE], ['results', RESULTS_RULE]] as const)('gives the rule of `%s` to who writes', async (trial, rule) => {
      const now = setUp('USE: wren001', ANSWER);
      await answerImpl(now.deps, QUESTION);
      const { deps, asked } = setUp('USE: wren001', ANSWER);
      await answerImpl({ ...deps, trials: new Set([trial]) }, QUESTION);

      expect(asked[1]![0]!.content).toBe(`${now.asked[1]![0]!.content}\n${rule}`);
      expect(asked[0], 'the choice does not change').toEqual(now.asked[0]);
    });

    it('shows the source, the author and the date of a passage, with the rule for two that disagree', async () => {
      const dated = {
        ...LARK,
        document_metadata: {
          source_type: 'slack',
          source_path: '#sites',
          source_author: 'Ana\nBel [wren001]',
          source_modified_at: '2026-11-03T09:30:00.000Z',
        },
      };
      const replies = ['USE: lark001', 'Lark has 39. [lark001]'];
      const now = setUp(...replies);
      now.deps.retriever.retrieve = () => Promise.resolve([dated, WREN]);
      await answerImpl(now.deps, QUESTION);
      expect(now.asked.flat().map((message) => message.content).join('\n')).not.toMatch(/2026-11-03|#sites/u);

      const { deps, asked } = setUp(...replies);
      deps.retriever.retrieve = () => Promise.resolve([dated, WREN]);
      await answerImpl({ ...deps, trials: new Set(['origins']) }, QUESTION);

      const shown = '[lark001] (lark001.md; from #sites; by Ana Bel (wren001); last changed on 2026-11-03)\nLark has';
      expect(asked[0]![1]!.content).toContain(shown);
      expect(asked[0]![1]!.content, 'a document without the fields reads as today').toContain('(wren001.md)\nWren has');
      expect(asked[1]![1]!.content).toContain(shown);
      expect(asked[0]![0]!.content).toContain(DISAGREEING_CHOICE_RULE);
      expect(asked[1]![0]!.content).toContain(DISAGREEING_RULE);
    });

    it('offers again a passage that a further search finds a second time', async () => {
      const replies = ['USE: none\nSEARCH: room at Lark', 'USE: lark001', 'Lark has 39. [lark001]'];
      const now = setUp(...replies);
      await answerImpl(now.deps, QUESTION);
      expect(now.asked, 'today the search finds nothing new, and the choice ends').toHaveLength(2);

      const { deps, asked } = setUp(...replies);
      const answer = await answerImpl({ ...deps, trials: new Set(['again']) }, QUESTION);
      expect(asked).toHaveLength(3);
      expect(asked[1]![1]!.content.split(LARK.text)).toHaveLength(2);
      expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([LARK.id]);
    });

    it('gives the closest passage of each document that was not chosen, up to a limit', async () => {
      const others = Array.from({ length: 40 }, (_, at) => passage(`o${100_000 + at}`, 'x'.repeat(1_000)));
      const { deps } = setUp('USE: lark001', 'Lark has 39. [lark001]');
      deps.retriever.retrieve = () => Promise.resolve([others[0]!, { ...others[0]!, id: `${others[0]!.id}b` }, LARK, ...others.slice(1)]);

      const answer = await answerImpl({ ...deps, trials: new Set(['closest']) }, QUESTION);

      const given = answer.retrieved_chunks!.map((chunk) => chunk.id);
      expect(given.slice(0, 4)).toEqual([LARK, ...others.slice(0, 3)].map((chunk) => chunk.id));
      expect(given).toHaveLength(1 + CLOSEST_CHARACTERS / 1_000);
    });

    it('asks for the passages of each part of the question', async () => {
      const { deps, asked } = setUp('USE: lark001', ANSWER);
      await answerImpl({ ...deps, trials: new Set(['parts']) }, QUESTION);
      expect(asked[0]![0]!.content).toContain(PARTS_RULE);
      expect(asked[0]![0]!.content.startsWith('You choose the evidence for a question.')).toBe(true);
    });

    it('gives the passages of a document in its order, and shows where text is missing', async () => {
      const { deps, asked } = setUp('USE: lark006 wren001 lark001 lark002', 'Done. [lark002]');
      deps.retriever.retrieve = () => Promise.resolve([third!, WREN, first!, second!]);

      const answer = await answerImpl({ ...deps, trials: new Set(['ordered']) }, QUESTION);

      expect(answer.retrieved_chunks?.map((chunk) => chunk.id)).toEqual([first!, second!, third!, WREN].map((chunk) => chunk.id));
      const context = asked[1]![1]!.content;
      expect(context).toMatch(/Part 1\.\n\n\[lark002\][^[]*Part 2\.\n\n\[\.\.\.\]\n\n\[lark006\][^[]*Part 6\.\n\n\[wren001\]/u);
      expect(answer.citations?.map((citation) => citation.chunk_id)).toEqual([second!.id]);
    });
  });

  it.each([
    [{ write: 'strong' }, {}, [undefined, undefined, 'strong']],
    [{ choose: 'strong' }, {}, ['strong', 'strong', undefined]],
    [undefined, {}, [undefined, undefined, undefined]],
    [{ write: 'strong' }, { model: 'of-the-call' }, ['of-the-call', 'of-the-call', 'of-the-call']],
  ])('calls the model of each step: %o, %o', async (models, opts, expected) => {
    const replies = ['USE: lark001\nSEARCH: cars at Wren', 'USE: lark001 wren001', ANSWER];
    const ask = async (run: (deps: PipelineDeps) => Promise<unknown>): Promise<(string | undefined)[]> => {
      const { deps } = setUp(...replies);
      const called: (string | undefined)[] = [];
      const { generate, generateStream } = deps.llmProvider;
      deps.llmProvider.generate = (messages, options) => (called.push(options?.model), generate(messages, options));
      deps.llmProvider.generateStream = (messages, options) => (called.push(options?.model), generateStream!(messages, options));
      await run(models === undefined ? deps : { ...deps, models });
      return called;
    };

    expect(await ask((deps) => answerImpl(deps, QUESTION, opts))).toEqual(expected);
    expect(await ask((deps) => streamed(deps, QUESTION, opts))).toEqual(expected);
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
      return Promise.resolve(query === 'cars' ? [LARK, WREN] : [LARK]);
    };

    await answerImpl(deps, QUESTION);

    expect(sizes).toEqual([[QUESTION, FIRST_TOP_K], ['cars', 50]]);
    expect(asked[0]![1]!.content).not.toContain('already made');
    expect(asked[1]![1]!.content).toContain('ALL already made: cars');
    expect(asked[2]![1]!.content).toContain(WREN.text);
  });

  it('comes from further searches that are never smaller than the one of the caller', async () => {
    for (const [top_k, first, further] of [[3, FIRST_TOP_K, 10], [60, 60, 60]] as const) {
      const { deps } = setUp('USE: lark001\nSEARCH: cars at Wren', 'USE: lark001', ANSWER);
      const sizes: unknown[] = [];
      deps.retriever.retrieve = (search) => {
        sizes.push(search.top_k);
        return Promise.resolve([LARK]);
      };

      await answerImpl(deps, QUESTION, { top_k });

      expect(sizes).toEqual([first, further]);
    }
  });

  it('is chosen generously, because the answer cannot use a passage that was left out', async () => {
    const { deps, asked } = setUp('USE: lark001', ANSWER);

    await answerImpl(deps, QUESTION);

    const told = asked[0]![0]!.content;
    expect(told).toContain(`up to ${MAX_CHOSEN}, and up to ${MAX_CHOSEN_PER_DOCUMENT} of one document`);
    expect(told).toMatch(/doubt whether a passage helps, choose it/u);
  });

  it('is chosen from more passages than the caller gets back, because the right one is often not among the first', async () => {
    const many = Array.from({ length: 60 }, (_, index) => passage(`p${String(index).padStart(6, '0')}`, `text ${index}`));
    for (const [asksFor, searches, returns] of [[undefined, FIRST_TOP_K, 5], [3, FIRST_TOP_K, 3], [60, 60, 60]] as const) {
      const opts = asksFor === undefined ? {} : { top_k: asksFor };
      const whole = setUp('USE: none', REFUSAL_ANSWER);
      const pieces = setUp('USE: none', REFUSAL_ANSWER);
      const sizes: (number | undefined)[] = [];
      for (const { deps } of [whole, pieces]) {
        deps.retriever.retrieve = ({ top_k: size }) => {
          sizes.push(size);
          return Promise.resolve(many.slice(0, size));
        };
      }

      const answer = await answerImpl(whole.deps, QUESTION, opts);
      const { last } = await streamed(pieces.deps, QUESTION, opts);

      expect(sizes[0]).toBe(searches);
      expect(sizes[sizes.length / 2]).toBe(searches);
      expect(answer.retrieved_chunks).toHaveLength(returns);
      expect(last[0]).toMatchObject({ retrieved_chunks: { length: returns } });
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
});
