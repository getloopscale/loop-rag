import { describe, expect, it } from 'vitest';

import type { Cache } from '../caches/index.js';
import type { LlmProvider, LlmResponse } from '../llm-providers/index.js';

import { createLlmQueryClassifier } from './llm-query-classifier.js';

/** A provider returning a fixed reply text, counting calls. */
function stubProvider(reply: string): { provider: LlmProvider; calls: () => number } {
  let n = 0;
  return {
    provider: {
      generate: (): Promise<LlmResponse> => {
        n++;
        return Promise.resolve({ text: reply, finishReason: 'stop', usage: { totalTokens: 10 } } as LlmResponse);
      },
    },
    calls: () => n,
  };
}
function throwingProvider(): LlmProvider {
  return { generate: () => Promise.reject(new Error('llm down')) };
}
/** An in-memory Cache (fail-open, no TTL logic needed for the test). */
function memCache(): Cache {
  const m = new Map<string, unknown>();
  return {
    get: <T>(ns: string, key: string): Promise<T | undefined> => Promise.resolve(m.get(`${ns}:${key}`) as T | undefined),
    set: <T>(ns: string, key: string, value: T): Promise<void> => {
      m.set(`${ns}:${key}`, value);
      return Promise.resolve();
    },
    delete: (ns: string, key: string): Promise<void> => {
      m.delete(`${ns}:${key}`);
      return Promise.resolve();
    },
  };
}

describe('createLlmQueryClassifier (ROADMAP-v7 M2)', () => {
  it('test_llm_classifier_parses_each_class', async () => {
    for (const cls of ['local_fact', 'global_sensemaking', 'multi_hop'] as const) {
      const { provider } = stubProvider(cls);
      const classifier = createLlmQueryClassifier(provider);
      expect(await classifier.classify('some query')).toBe(cls);
    }
  });

  it('test_llm_classifier_parses_class_buried_in_prose', async () => {
    const { provider } = stubProvider('This is a multi_hop question because it links two entities.');
    const classifier = createLlmQueryClassifier(provider);
    expect(await classifier.classify('q')).toBe('multi_hop');
  });

  it('test_llm_classifier_falls_back_to_heuristic_on_bad_reply', async () => {
    // Garbage reply → no class parsed → the heuristic decides. A global-shaped query → global_sensemaking.
    const { provider } = stubProvider('I am not sure, could be anything');
    const classifier = createLlmQueryClassifier(provider);
    expect(await classifier.classify('What are the overarching themes across the documents?')).toBe('global_sensemaking');
  });

  it('test_llm_classifier_falls_back_to_heuristic_on_llm_error', async () => {
    const classifier = createLlmQueryClassifier(throwingProvider());
    // The LLM throws → the heuristic decides (a factual query → local_fact), never throws.
    expect(await classifier.classify('When was ENIAC built?')).toBe('local_fact');
  });

  it('test_llm_classifier_cache_hit_skips_llm', async () => {
    const { provider, calls } = stubProvider('multi_hop');
    const classifier = createLlmQueryClassifier(provider, { cache: memCache() });
    const q = 'which codebreaker later worked on the Manchester machines';
    expect(await classifier.classify(q)).toBe('multi_hop');
    expect(await classifier.classify(q)).toBe('multi_hop'); // 2nd is a cache hit
    expect(calls()).toBe(1); // only ONE LLM call for two classifies
  });

  it('test_llm_classifier_ceiling_degrades_to_heuristic', async () => {
    // A cap of 0 → the ceiling is already spent → the heuristic decides without an LLM call.
    const { provider, calls } = stubProvider('multi_hop');
    const classifier = createLlmQueryClassifier(provider, { tokenCap: 0 });
    expect(await classifier.classify('When was ENIAC built?')).toBe('local_fact'); // heuristic
    expect(calls()).toBe(0); // fail-closed: no LLM call past the ceiling
  });
});
