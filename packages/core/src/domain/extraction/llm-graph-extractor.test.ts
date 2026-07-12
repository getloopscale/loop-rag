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

/** A provider that returns a scripted response per call (round-by-round). */
function scriptedProvider(scripts: { text: string; tokens?: number }[]): { provider: LlmProvider; calls: () => number } {
  let i = 0;
  const provider: LlmProvider = {
    async generate(): Promise<LlmResponse> {
      const s = scripts[Math.min(i, scripts.length - 1)];
      i += 1;
      return { text: s?.text ?? '', finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0, totalTokens: s?.tokens ?? 0 } };
    },
  };
  return { provider, calls: () => i };
}

describe('createLlmGraphExtractor — gleaning (ROADMAP-v6 M2 T1.1)', () => {
  const ROUND1 = '("entity"<|>ADA<|>PERSON<|>a)##<|COMPLETE|>';
  const GLEAN = '("entity"<|>BABBAGE<|>PERSON<|>b)##<|COMPLETE|>';

  it('test_gleaning_accumulates_entities_across_rounds', async () => {
    // Round 1 finds ADA, the CONTINUE round finds BABBAGE → both returned.
    const sp = scriptedProvider([{ text: ROUND1, tokens: 10 }, { text: GLEAN, tokens: 5 }]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 1 });
    const { entities } = await extractor.extract('text');
    const names = entities.map((e) => e.normalizedName).sort();
    expect(names).toEqual([normalizeEntityName('ADA'), normalizeEntityName('BABBAGE')].sort());
  });

  it('test_gleaning_accumulates_tokens_once_with_the_sum', async () => {
    const seen: { totalTokens: number }[] = [];
    const sp = scriptedProvider([{ text: ROUND1, tokens: 10 }, { text: GLEAN, tokens: 5 }]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 1, onUsage: (u) => seen.push(u) });
    await extractor.extract('text');
    expect(seen).toHaveLength(1); // ONCE per chunk
    expect(seen[0]?.totalTokens).toBe(15); // 10 (round 1) + 5 (gleaning round)
  });

  it('test_gleaning_zero_rounds_is_single_pass', async () => {
    const sp = scriptedProvider([{ text: ROUND1, tokens: 10 }]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 0 });
    await extractor.extract('text');
    expect(sp.calls()).toBe(1); // exactly one generate — M0 behavior
  });

  it('test_gleaning_two_continue_rounds_when_loop_says_yes', async () => {
    // maxGleanings=2 + the model keeps saying 'Y' → TWO CONTINUE rounds run. This pins
    // the loop arithmetic (round >= maxGleanings-1): initial + CONTINUE + LOOP('Y') +
    // CONTINUE + break(last round) = 4 calls, all three entities present.
    const GLEAN2 = '("entity"<|>LOVELACE<|>PERSON<|>c)##<|COMPLETE|>';
    const sp = scriptedProvider([
      { text: ROUND1, tokens: 1 }, // initial
      { text: GLEAN, tokens: 1 }, // CONTINUE round 0
      { text: 'Y', tokens: 1 }, // LOOP → keep going
      { text: GLEAN2, tokens: 1 }, // CONTINUE round 1 (last → break, no LOOP after)
    ]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 2 });
    const { entities } = await extractor.extract('text');
    expect(sp.calls()).toBe(4);
    const names = entities.map((e) => e.normalizedName).sort();
    expect(names).toEqual([normalizeEntityName('ADA'), normalizeEntityName('BABBAGE'), normalizeEntityName('LOVELACE')].sort());
  });

  it('test_gleaning_garbage_loop_answer_is_treated_as_stop', async () => {
    // A non-Y loop answer (not a clean Y/N) is fail-soft → treated as "done" (stop).
    const sp = scriptedProvider([
      { text: ROUND1, tokens: 1 },
      { text: GLEAN, tokens: 1 }, // CONTINUE round 0
      { text: 'maybe?', tokens: 1 }, // LOOP → not 'Y' → stop
    ]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 2 });
    await extractor.extract('text');
    expect(sp.calls()).toBe(3); // stopped after the garbage answer, NOT a 2nd CONTINUE
  });

  it('test_gleaning_stops_on_no_answer', async () => {
    // maxGleanings=2: round1, CONTINUE(round0), LOOP→'N' stops before round1's CONTINUE.
    const sp = scriptedProvider([
      { text: ROUND1, tokens: 1 }, // initial
      { text: GLEAN, tokens: 1 }, // CONTINUE round 0
      { text: 'N', tokens: 1 }, // LOOP check → stop
    ]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 2 });
    await extractor.extract('text');
    expect(sp.calls()).toBe(3); // initial + 1 continue + 1 loop-check (stopped), NOT the 2nd continue
  });

  it('test_gleaning_round_failure_keeps_prior_rounds', async () => {
    // The CONTINUE round throws → best-effort keeps round 1's ADA, never throws.
    let i = 0;
    const failing: LlmProvider = {
      async generate(): Promise<LlmResponse> {
        i += 1;
        if (i === 1) return { text: ROUND1, finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 10 } };
        throw new Error('round 2 boom');
      },
    };
    const extractor = createLlmGraphExtractor({ llmProvider: failing, maxGleanings: 1 });
    const { entities } = await extractor.extract('text');
    expect(entities.some((e) => e.normalizedName === normalizeEntityName('ADA'))).toBe(true);
  });
});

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
    const extractor = createLlmGraphExtractor({ llmProvider: stubProvider(RESPONSE), maxGleanings: 0 });
    const { edges } = await extractor.extract('some text');
    expect(edges[0]?.description).toBe('wrote programs for');
  });

  it('test_gleaning_upgrades_empty_edge_description_across_rounds', async () => {
    // Round 1 names the edge without a description; a gleaning round describes the same
    // pair → the dedup upgrades the empty description to the non-empty one.
    const noDesc = '("entity"<|>ADA<|>PERSON<|>a)##("entity"<|>ENGINE<|>ORGANIZATION<|>e)##("relationship"<|>ADA<|>ENGINE<|><|>7)##<|COMPLETE|>';
    const withDesc = '("relationship"<|>ADA<|>ENGINE<|>designed and programmed<|>7)##<|COMPLETE|>';
    const sp = scriptedProvider([{ text: noDesc, tokens: 1 }, { text: withDesc, tokens: 1 }]);
    const extractor = createLlmGraphExtractor({ llmProvider: sp.provider, maxGleanings: 1 });
    const { edges } = await extractor.extract('text');
    expect(edges).toHaveLength(1);
    expect(edges[0]?.description).toBe('designed and programmed');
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
      maxGleanings: 0, // single-pass — this test pins the one-call usage semantics
    });
    await extractor.extract('some text');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.totalTokens).toBe(30); // single call's usage totalTokens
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
