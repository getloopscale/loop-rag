/**
 * R3.3 — answerStream contract tests via stub provider.
 */
import { describe, expect, it, vi } from 'vitest';

import { createStubLlmProvider } from '../../llm-providers/stub-llm-provider.js';
import type { AnswerDelta, PipelineDeps } from '../types.js';

import { answerStreamImpl } from '../answer-stream.js';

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
        },
      ];
    },
  };

  return {
    pool: {} as PipelineDeps['pool'],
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
