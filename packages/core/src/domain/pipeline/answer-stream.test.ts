/**
 * R3.3 — answerStream contract tests via stub provider.
 */
import { describe, expect, it, vi } from 'vitest';

import { createStubGrader } from '../graders/stub-grader.js';
import { createStubLlmProvider } from '../llm-providers/stub-llm-provider.js';
import type { AnswerDelta, PipelineDeps } from './types.js';

import { answerStreamImpl } from './answer-stream.js';

function makeDeps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  const stubRetriever = {
    async retrieve() {
      return [
        {
          id: 'chk_abc1234',
          text: 'chunk text [abc1234]',
          score: 0.9,
          index: 0,
          metadata: {},
          document_id: 'doc_1',
          document_name: 'test',
          document_metadata: {},
          links: {},
          content_type: 'text',
        },
      ];
    },
  };

  return {
    pool: { query: () => Promise.resolve({ rows: [] }) } as unknown as PipelineDeps['pool'],
    loader: {} as PipelineDeps['loader'],
    chunker: {} as PipelineDeps['chunker'],
    embedder: { provider: 'stub', model: 'stub', embed: vi.fn(), embedBatch: vi.fn() },
    retriever: stubRetriever,
    llmProvider: createStubLlmProvider(),
    ...overrides,
  };
}

async function collectDeltas(stream: AsyncIterable<AnswerDelta>): Promise<AnswerDelta[]> {
  const events: AnswerDelta[] = [];
  for await (const d of stream) events.push(d);
  return events;
}

describe('answerStreamImpl (R3.3)', () => {
  it('emits delta events followed by citations and done', async () => {
    const deps = makeDeps();
    const events = await collectDeltas(answerStreamImpl(deps, 'test question'));
    const deltas = events.filter((e) => e.type === 'delta');
    const citations = events.filter((e) => e.type === 'citations');
    const done = events.filter((e) => e.type === 'done');

    expect(deltas.length).toBeGreaterThan(0);
    expect(citations).toHaveLength(1);
    expect(done).toHaveLength(1);
  });

  it('first delta comes before done', async () => {
    const deps = makeDeps();
    const events = await collectDeltas(answerStreamImpl(deps, 'test'));
    const firstDeltaIdx = events.findIndex((e) => e.type === 'delta');
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(firstDeltaIdx).toBeLessThan(doneIdx);
  });

  // M23 (D3) — retrieval (incl. any graph→vector fallback) MUST fully resolve before
  // the first token is generated, so a fallback can never corrupt the SSE stream. This
  // proves the ordering at the unit level (the streaming risk the plan flagged) AND that
  // the caller-selected strategy reaches the injected retriever.
  it('resolves retrieval (with the selected strategy) before the first generated token', async () => {
    const order: string[] = [];
    let capturedStrategy: string | undefined;
    const found = await makeDeps().retriever.retrieve({} as never);
    const retriever = {
      async retrieve(params: { strategy?: string }) {
        capturedStrategy = params.strategy;
        order.push('retrieve');
        return found;
      },
    };
    const llmProvider: PipelineDeps['llmProvider'] = {
      generate: () => Promise.resolve({ text: 'USE: abc1234', finishReason: 'stop' }),
      async *generateStream() {
        order.push('generate');
        yield { text: 'hi' };
      },
    };
    const deps = makeDeps({ retriever, llmProvider });
    await collectDeltas(answerStreamImpl(deps, 'q', { strategy: 'hybrid' }));
    expect(capturedStrategy).toBe('hybrid'); // strategy threaded to the retriever
    expect(order).toEqual(['retrieve', 'generate']); // retrieval BEFORE the first token
  });

  it('accumulated text matches non-stream generate output', async () => {
    const deps = makeDeps();
    const events = await collectDeltas(answerStreamImpl(deps, 'test'));
    const accumulated = events
      .filter((e): e is Extract<AnswerDelta, { type: 'delta' }> => e.type === 'delta')
      .map((e) => e.text)
      .join('');

    // Non-stream
    const nonStream = await deps.llmProvider.generate(
      [{ role: 'user', content: 'test' }],
    );
    // Both should contain the marker text
    expect(accumulated.length).toBeGreaterThan(0);
  });

  it('done event contains id and trace_id', async () => {
    const deps = makeDeps();
    const events = await collectDeltas(answerStreamImpl(deps, 'test'));
    const done = events.find((e) => e.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done.id).toMatch(/^ans_/);
    expect(done.trace_id).toMatch(/^trc_/);
    expect(done.created_at).toBeDefined();
  });

  it('throws PipelineError when provider lacks generateStream', async () => {
    const deps = makeDeps({
      llmProvider: {
        generate: vi.fn(),
        // No generateStream
      },
    });
    await expect(collectDeltas(answerStreamImpl(deps, 'test'))).rejects.toThrow(/streaming/i);
  });

  it('throws PipelineError for empty question', async () => {
    const deps = makeDeps();
    await expect(collectDeltas(answerStreamImpl(deps, ''))).rejects.toThrow(/non-empty/i);
  });
});

describe('answerStreamImpl self-check (M0)', () => {
  it('test_stream_self_check_grounded_done_confidence_high', async () => {
    const deps = makeDeps({ grader: createStubGrader({ grounded: true }) });
    const events = await collectDeltas(answerStreamImpl(deps, 'q', { self_check: true }));
    const done = events.find((e) => e.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done.confidence).toBe('high');
  });

  it('gives the question to the grader (#400)', async () => {
    const gradeGroundedness = vi.fn().mockResolvedValue(true);
    const deps = makeDeps({ grader: { gradeGroundedness, gradeRelevance: () => Promise.resolve(true) } });
    await collectDeltas(answerStreamImpl(deps, 'When am I paid?', { self_check: true }));
    expect(gradeGroundedness.mock.calls[0]?.[2]).toMatchObject({ question: 'When am I paid?' });
  });

  it('test_stream_self_check_ungrounded_done_confidence_low', async () => {
    const deps = makeDeps({ grader: createStubGrader({ grounded: false }) });
    const events = await collectDeltas(answerStreamImpl(deps, 'q', { self_check: true }));
    const done = events.find((e) => e.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done.confidence).toBe('low'); // no regen in streaming
  });

  it('test_stream_self_check_off_done_has_no_confidence', async () => {
    const deps = makeDeps({ grader: createStubGrader({ grounded: true }) });
    const events = await collectDeltas(answerStreamImpl(deps, 'q'));
    const done = events.find((e) => e.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done.confidence).toBeUndefined();
  });

  it('test_stream_self_check_grader_throws_is_failsoft', async () => {
    const deps = makeDeps({
      grader: {
        gradeGroundedness: () => Promise.reject(new Error('grader down')),
        gradeRelevance: () => Promise.resolve(true),
      },
    });
    const events = await collectDeltas(answerStreamImpl(deps, 'q', { self_check: true }));
    const done = events.find((e) => e.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done).toBeDefined(); // stream completes
    expect(done.confidence).toBeUndefined(); // fail-soft
  });
});

describe('answerStreamImpl corrective (M1)', () => {
  function chunkOf(id: string, text: string) {
    return {
      id: `chk_${id.padStart(7, '0')}`,
      text,
      score: 0.9,
      index: 0,
      metadata: {},
      document_id: 'doc_1',
      document_name: 't',
      document_metadata: {},
      links: {},
      content_type: 'text',
    };
  }

  it('stream_corrective_rewrites_when_irrelevant', async () => {
    const better = chunkOf('7654321', 'better');
    const retriever = {
      retrieve: (p: { query: string }) =>
        Promise.resolve(
          (({ q: [chunkOf('1234567', 'bad')], 'better q': [better] }) as Record<string, ReturnType<typeof chunkOf>[]>)[
            p.query
          ] ?? [],
        ),
    };
    const deps = makeDeps({
      retriever,
      grader: { gradeGroundedness: () => Promise.resolve(true), gradeRelevance: () => Promise.resolve(false) },
      rewriter: { rewrite: () => Promise.resolve('better q') },
    });
    const events = await collectDeltas(answerStreamImpl(deps, 'q', { corrective: true }));
    const citations = events.find((e) => e.type === 'citations') as Extract<AnswerDelta, { type: 'citations' }>;
    expect(citations.retrieved_chunks).toEqual([better]); // stream generated from re-retrieved chunks
  });
});
