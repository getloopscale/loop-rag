import { describe, expect, it, vi } from 'vitest';

import type { GenerateOptions, LlmProvider, LlmResponse, Message } from '../llm-providers/types.js';

import { createLlmGraphExtractor } from './llm-graph-extractor.js';
import { normalizeEntityName } from './graph-extractor.js';

// ROADMAP-v6 M0 (T2.1) — the LlmGraphExtractor adapter maps a parsed MS-GraphRAG
// response into the Extraction shape the pipeline consumes. Stub LlmProvider only
// (no real tokens).

const RESPONSE =
  '("entity"<|>ADA LOVELACE<|>PERSON<|>A mathematician)##' +
  '("entity"<|>ANALYTICAL ENGINE<|>ORGANIZATION<|>A computer)##' +
  '("relationship"<|>ADA LOVELACE<|>ANALYTICAL ENGINE<|>wrote programs for<|>9)##' +
  '("relationship"<|>ADA LOVELACE<|>GHOST ENTITY<|>links to a non-extracted entity<|>5)##' +
  '<|COMPLETE|>';

function stubProvider(content: string, spy?: (m: Message[], o?: GenerateOptions) => void): LlmProvider {
  return {
    async generate(messages: Message[], opts?: GenerateOptions): Promise<LlmResponse> {
      spy?.(messages, opts);
      return { text: content, finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 } };
    },
  };
}

describe('createLlmGraphExtractor (ROADMAP-v6 M0 T2.1)', () => {
  it('test_llm_extractor_maps_response_to_typed_extraction', async () => {
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(RESPONSE) });
    const { entities, edges } = await extractor.extract('some text');

    const ada = entities.find((e) => e.normalizedName === normalizeEntityName('ADA LOVELACE'));
    expect(ada).toBeDefined();
    expect(ada?.type).toBe('PERSON');
    expect(ada?.mentionCount).toBe(1);
    // Edge between the two REAL entities is present with an integer weight.
    expect(edges).toHaveLength(1);
    expect(edges[0]?.srcNormalizedName).toBe(normalizeEntityName('ADA LOVELACE'));
    expect(edges[0]?.dstNormalizedName).toBe(normalizeEntityName('ANALYTICAL ENGINE'));
    expect(Number.isInteger(edges[0]?.weight)).toBe(true);
  });

  it('test_llm_extractor_drops_orphan_edges', async () => {
    // The relationship to GHOST ENTITY (never extracted as an entity) is dropped.
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(RESPONSE) });
    const { edges } = await extractor.extract('some text');
    expect(edges.every((e) => e.dstNormalizedName !== normalizeEntityName('GHOST ENTITY'))).toBe(true);
  });

  it('test_llm_extractor_passes_temperature_zero', async () => {
    const spy = vi.fn();
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(RESPONSE, spy) });
    await extractor.extract('some text');
    const opts = spy.mock.calls[0]?.[1] as GenerateOptions | undefined;
    expect(opts?.temperature).toBe(0);
  });

  it('test_llm_extractor_fail_soft_on_llm_error', async () => {
    // Extraction is best-effort (a derived index, never a data-loss path): an LLM
    // failure degrades to an empty extraction for that chunk, never a throw.
    const failing: LlmProvider = {
      async generate(): Promise<LlmResponse> {
        throw new Error('LLM 500');
      },
    };
    const extractor = createLlmGraphExtractor({ llmProvider: failing });
    await expect(extractor.extract('x')).resolves.toEqual({ entities: [], edges: [] });
  });
});
