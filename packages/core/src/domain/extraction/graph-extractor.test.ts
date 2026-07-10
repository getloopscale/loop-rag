import { describe, expect, it } from 'vitest';

import { createHeuristicExtractor } from './graph-extractor.js';

describe('heuristic graph extractor', () => {
  const extractor = createHeuristicExtractor();

  it('extracts_capitalized_multiword_entities', () => {
    const { entities } = extractor.extract('Acme Corp acquired Beta Inc in Berlin last year.');
    const names = entities.map((e) => e.normalizedName);
    expect(names).toContain('acme corp');
    expect(names).toContain('beta inc');
    expect(names).toContain('berlin');
    // "acquired", "last", "year" are lowercase → not entities.
    expect(names).not.toContain('acquired');
  });

  it('emits_cooccurrence_edges_within_chunk', () => {
    const { edges } = extractor.extract('Acme Corp acquired Beta Inc in Berlin.');
    const pairs = edges.map((e) => `${e.srcNormalizedName}|${e.dstNormalizedName}`);
    // Undirected, canonicalized (lexical): 'acme corp' < 'berlin' < 'beta inc'
    // ('ber' < 'bet'). Assert the canonical pair strings.
    expect(pairs).toContain('acme corp|beta inc');
    expect(pairs).toContain('acme corp|berlin');
    expect(pairs).toContain('berlin|beta inc');
  });

  it('dedupes_repeated_entity_and_counts_mentions_no_self_edge', () => {
    const { entities, edges } = extractor.extract('Acme Corp grew. Acme Corp shipped Widgets.');
    const acme = entities.find((e) => e.normalizedName === 'acme corp');
    expect(acme?.mentionCount).toBe(2);
    // No self-edge acme corp — acme corp.
    expect(edges.every((e) => e.srcNormalizedName !== e.dstNormalizedName)).toBe(true);
  });

  it('empty_or_stopword_only_text_yields_no_entities', () => {
    expect(extractor.extract('the and of it').entities).toHaveLength(0);
    expect(extractor.extract('').entities).toHaveLength(0);
    expect(extractor.extract('   ').edges).toHaveLength(0);
  });

  it('drops_sentence_initial_stopword_capitalization', () => {
    // "The" and "In" are capitalized only as sentence starters → not entities.
    const { entities } = extractor.extract('The report shipped. In Berlin, Acme Corp grew.');
    const names = entities.map((e) => e.normalizedName);
    expect(names).not.toContain('the');
    expect(names).not.toContain('in');
    expect(names).toContain('berlin');
    expect(names).toContain('acme corp');
  });

  it('caps_entities_per_chunk_at_the_configured_maximum', () => {
    const capped = createHeuristicExtractor({ maxEntitiesPerChunk: 2 });
    const { entities } = capped.extract('Alpha Beta Gamma Delta Epsilon'); // 1 span of 5 caps → 1 entity
    // A single multi-word span counts as one entity; use separate sentences to exceed the cap.
    const { entities: many } = capped.extract('Alpha. Beta. Gamma. Delta.');
    expect(entities.length).toBeLessThanOrEqual(2);
    expect(many.length).toBe(2); // capped at 2 distinct entities
  });
});
