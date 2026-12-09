import type { Tokenizer } from 'looprag-core/chunkers';
import type { Embedder } from 'looprag-core/embedders';
import type { LlmDelta, LlmProvider, Message } from 'looprag-core/llm-providers';
import { describe, expect, it } from 'vitest';

import { meteringEmbedder, meteringLlmProvider } from './metering.js';
import { costUsd, percentile } from './pricing.js';

/** Fake tokenizer: 1 token per whitespace-split word (deterministic). */
const fakeTokenizer: Tokenizer = {
  encode: (text: string) => text.trim().split(/\s+/).filter(Boolean).map((_, i) => i),
  decode: () => '',
};

function fakeEmbedder(): Embedder {
  return {
    provider: 'stub',
    model: 'stub',
    embed: () => Promise.resolve([0.1]),
    embedBatch: (texts: string[]) => Promise.resolve(texts.map(() => [0.1])),
  };
}

describe('metering decorators + pricing (T1.1)', () => {
  it('test_metering_embedder_accumulates_input_tokens', async () => {
    const { embedder, usage } = meteringEmbedder(fakeEmbedder(), fakeTokenizer);
    await embedder.embed('one two three'); // 3 tokens
    await embedder.embedBatch(['a b', 'c d e']); // 2 + 3 = 5
    expect(usage().tokensIn).toBe(8);
  });

  it('test_metering_llm_accumulates_usage', async () => {
    const real: LlmProvider = {
      generate: () =>
        Promise.resolve({
          text: 'x',
          finishReason: 'stop' as const,
          usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 },
        }),
    };
    const { llmProvider, usage } = meteringLlmProvider(real);
    await llmProvider.generate([{ role: 'user', content: 'q' }] as Message[]);
    expect(usage()).toEqual({ promptTokens: 10, completionTokens: 4 });
  });

  it('test_metering_llm_stream_accumulates_final_delta_usage', async () => {
    const real: LlmProvider = {
      generate: () => Promise.resolve({ text: 'x', finishReason: 'stop' as const }),
       
      async *generateStream(): AsyncIterable<LlmDelta> {
        yield { text: 'a' };
        yield { text: 'b', usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 } };
      },
    };
    const { llmProvider, usage } = meteringLlmProvider(real);
    for await (const _ of llmProvider.generateStream!([] as Message[])) {
      // drain
    }
    expect(usage()).toEqual({ promptTokens: 7, completionTokens: 3 });
  });

  it('test_costusd_sums_by_model', () => {
    // text-embedding-3-small: 0.00002/1k in. 2000 in → 0.00004
    expect(costUsd(2000, 0, 'text-embedding-3-small')).toBeCloseTo(0.00004, 8);
    // gpt-4o-mini: 0.00015 in + 0.0006 out per 1k. 1000 in + 1000 out → 0.00075
    expect(costUsd(1000, 1000, 'gpt-4o-mini')).toBeCloseTo(0.00075, 8);
  });

  it('test_costusd_unknown_model_returns_zero', () => {
    expect(costUsd(1000, 500, 'stub')).toBe(0);
    expect(costUsd(1000, 500, 'some-unlisted-model')).toBe(0);
  });

  it('test_percentile_edges', () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });
});
