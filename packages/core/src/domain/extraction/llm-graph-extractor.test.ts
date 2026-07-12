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

  it('test_llm_extractor_maps_relationship_description_onto_edge', async () => {
    // ROADMAP-v6 M2 — the parsed relationship description flows onto the edge.
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(RESPONSE) });
    const { edges } = await extractor.extract('some text');
    expect(edges[0]?.description).toBe('wrote programs for');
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

  it('test_llm_extractor_propagates_abort_error', async () => {
    // Cancellation is NOT swallowed — an AbortError propagates so the caller stops.
    const aborting: LlmProvider = {
      async generate(): Promise<LlmResponse> {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    };
    const extractor = createLlmGraphExtractor({ llmProvider: aborting });
    await expect(extractor.extract('x')).rejects.toThrow('aborted');
  });

  it('test_llm_extractor_reports_usage_via_callback', async () => {
    const seen: { totalTokens: number }[] = [];
    const extractor = createLlmGraphExtractor({
      llmProvider: stubProvider(RESPONSE),
      onUsage: (u) => seen.push(u),
    });
    await extractor.extract('some text');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.totalTokens).toBe(30); // stub usage totalTokens
  });

  it('test_llm_extractor_reports_zero_tokens_when_usage_absent', async () => {
    // A provider that omits `usage` → onUsage receives 0 (the ceiling never crashes,
    // and a usage-less provider simply meters 0 — a documented, tested behavior).
    const noUsage: LlmProvider = {
      async generate(): Promise<LlmResponse> {
        return { text: RESPONSE, finishReason: 'stop' }; // no usage field
      },
    };
    const seen: { totalTokens: number }[] = [];
    const extractor = createLlmGraphExtractor({ llmProvider: noUsage, onUsage: (u) => seen.push(u) });
    await extractor.extract('some text');
    expect(seen[0]?.totalTokens).toBe(0);
  });

  it('test_llm_extractor_dedupes_entity_across_records', async () => {
    // Two records for the same normalized name → one node, mentionCount stays 1.
    const dup =
      '("entity"<|>Ada Lovelace<|>PERSON<|>first mention)##' +
      '("entity"<|>ADA LOVELACE<|>PERSON<|>second mention)##' +
      '<|COMPLETE|>';
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(dup) });
    const { entities } = await extractor.extract('x');
    const ada = entities.filter((e) => e.normalizedName === normalizeEntityName('ADA LOVELACE'));
    expect(ada).toHaveLength(1);
    expect(ada[0]?.mentionCount).toBe(1);
  });

  it('test_llm_extractor_drops_self_edge', async () => {
    // A relationship from an entity to itself is not an edge.
    const selfEdge =
      '("entity"<|>SOLO<|>PERSON<|>only entity)##' +
      '("relationship"<|>SOLO<|>SOLO<|>self reference<|>5)##' +
      '<|COMPLETE|>';
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(selfEdge) });
    const { edges } = await extractor.extract('x');
    expect(edges).toHaveLength(0);
  });

  it('test_llm_extractor_skips_empty_normalized_entity', async () => {
    // An entity name that normalizes to empty (control/whitespace only) is skipped.
    const emptyName =
      '("entity"<|>   <|>PERSON<|>blank name)##' +
      '("entity"<|>REAL<|>PERSON<|>ok)##' +
      '<|COMPLETE|>';
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(emptyName) });
    const { entities } = await extractor.extract('x');
    expect(entities.every((e) => e.normalizedName !== '')).toBe(true);
    expect(entities.some((e) => e.normalizedName === normalizeEntityName('REAL'))).toBe(true);
  });

  it('test_llm_extractor_clamps_edge_weight_to_positive_integer', async () => {
    // A sub-1 / fractional strength is clamped to a positive integer (the column is int).
    const fractional =
      '("entity"<|>A<|>PERSON<|>a)##' +
      '("entity"<|>B<|>PERSON<|>b)##' +
      '("relationship"<|>A<|>B<|>weakly related<|>0.4)##' +
      '<|COMPLETE|>';
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(fractional) });
    const { edges } = await extractor.extract('x');
    expect(edges).toHaveLength(1);
    expect(edges[0]?.weight).toBe(1); // Math.max(1, Math.round(0.4)) = 1
    expect(Number.isInteger(edges[0]?.weight)).toBe(true);
  });
});
