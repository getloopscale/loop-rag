import { describe, expect, it } from 'vitest';

import {
  extractCitations,
  formatChunksForPrompt,
  shortIdFor,
} from './_internal/citations.js';
import type { ScoredChunk } from 'looprag-contract/chunk';

function makeChunk(id: string, text: string, document_id = 'doc_xxx'): ScoredChunk {
  return {
    id,
    text,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id,
    document_name: 'sample.txt',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

describe('citations._internal (R1.5 T2.1)', () => {
  it('shortIdFor_returns_last_7_chars_of_cuid2_id', () => {
    expect(shortIdFor('chk_abcdefghij1234567890zzzz')).toBe('890zzzz');
    expect(shortIdFor('chk_short')).toBe('k_short');
  });

  it('formatChunks_emits_shortId_prefix_per_chunk', () => {
    const chunks = [
      makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'first text'),
      makeChunk('chk_bbbbbbbbbbbbbbbbbbbbabc1234', 'second text'),
    ];
    const result = formatChunksForPrompt(chunks);
    expect(result.text).toContain('[1234567] (sample.txt)\nfirst text');
    expect(result.text).toContain('[abc1234] (sample.txt)\nsecond text');
    expect(result.shortIdMap.size).toBe(2);
  });

  it('EC-3: formatChunks_and_extract_consistent_under_short_id_collision', () => {
    // Force collision: two chunks whose last-7 chars are identical
    const c1 = makeChunk('chk_aaaaaaaaaaaaaaaaaabc1234', 'first');
    const c2 = makeChunk('chk_bbbbbbbbbbbbbbbbbbbbbc1234', 'second'); // also ends abc1234... no
    // Actually let's pick IDs where last 7 are byte-equal
    const c1b = makeChunk('chk_aaaaaaaaaaaaaaaaaabc1234', 'first');
    const c2b = makeChunk('chk_xxxxxxxxxxxxxxxxxxbc1234', 'second');
    // last 7 of c1b = "abc1234"; last 7 of c2b = "bc1234x"... no, last 7 = "bc1234" only 6
    // Need IDs of >=7 chars where last 7 match
    const c1c = makeChunk('chk_alphabetic_abc1234', 'first');
    const c2c = makeChunk('chk_different___abc1234', 'second');
    void [c1, c2, c1b, c2b];
    // Both end in "abc1234"
    expect(shortIdFor(c1c.id)).toBe('abc1234');
    expect(shortIdFor(c2c.id)).toBe('abc1234');
    const result = formatChunksForPrompt([c1c, c2c]);
    // First chunk gets 7-char key; second falls back to 8-char (last 8)
    expect(result.text).toContain('[abc1234] (sample.txt)\nfirst');
    // c2c last 8 = "_abc1234"
    expect(result.text).toContain('[_abc1234] (sample.txt)\nsecond');
    expect(result.shortIdMap.size).toBe(2);
    expect(result.shortIdMap.get('abc1234')).toBe(c1c);
    expect(result.shortIdMap.get('_abc1234')).toBe(c2c);
    // Round-trip via extractCitations
    const llmOutput = 'See [abc1234] and [_abc1234] for details.';
    const cites = extractCitations(llmOutput, result.shortIdMap);
    expect(cites).toHaveLength(2);
    expect(cites[0]?.chunk_id).toBe(c1c.id);
    expect(cites[1]?.chunk_id).toBe(c2c.id);
  });

  it('extractCitations_recovers_chunk_id_via_regex', () => {
    const chunks = [makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'x', 'doc_1')];
    const result = formatChunksForPrompt(chunks);
    const cites = extractCitations('ANSWER: [1234567] is great.', result.shortIdMap);
    expect(cites).toHaveLength(1);
    expect(cites[0]).toEqual({ document_id: 'doc_1', chunk_id: 'chk_aaaaaaaaaaaaaaaaaaaa1234567', quote: 'x' });
  });

  it('extractCitations_dedupes_repeated_markers', () => {
    const chunks = [makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'x')];
    const result = formatChunksForPrompt(chunks);
    const cites = extractCitations(
      '[1234567] foo [1234567] bar [1234567] baz',
      result.shortIdMap,
    );
    expect(cites).toHaveLength(1);
  });

  it('extractCitations_ignores_hallucinated_markers_not_in_shortIdMap', () => {
    const result = formatChunksForPrompt([
      makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'x'),
    ]);
    const cites = extractCitations(
      '[1234567] real [zzzzzzz] hallucinated',
      result.shortIdMap,
    );
    expect(cites).toHaveLength(1);
    expect(cites[0]?.chunk_id).toBe('chk_aaaaaaaaaaaaaaaaaaaa1234567');
  });

  it('extractCitations_handles_empty_text_returns_empty_array', () => {
    expect(extractCitations('', new Map())).toEqual([]);
  });

  it('extractCitations_handles_uppercase_markers_case_insensitive', () => {
    const chunks = [makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234ABC', 'x')];
    const result = formatChunksForPrompt(chunks);
    // shortIdFor returns 'l234ABC' from cuid2 hypothetical; let's use what we set
    const sid = shortIdFor(chunks[0]!.id);
    // sid = "234ABC?" — last 7 chars of "...1234ABC" => "1234ABC"? no, last 7 = "234ABC?"
    // We have "aaaaaa1234ABC" — last 7 = "234ABC"... let's just check round-trip
    const upperMarker = `[${sid.toUpperCase()}]`;
    const cites = extractCitations(`ANSWER ${upperMarker}`, result.shortIdMap);
    expect(cites).toHaveLength(1);
  });

  it('extractCitations_returns_Citation_with_document_id_and_chunk_id_per_R0_1_schema', () => {
    const chunks = [makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'x', 'doc_target')];
    const result = formatChunksForPrompt(chunks);
    const cites = extractCitations('[1234567]', result.shortIdMap);
    expect(cites[0]).toMatchObject({
      document_id: 'doc_target',
      chunk_id: 'chk_aaaaaaaaaaaaaaaaaaaa1234567',
    });
  });

  it('formatChunks_empty_input_returns_empty_text_and_map', () => {
    const result = formatChunksForPrompt([]);
    expect(result.text).toBe('');
    expect(result.shortIdMap.size).toBe(0);
  });

  it.each(['[abc1234][def5678]', '[abc1234, def5678]', '[abc1234; def5678]', '[ABC1234,def5678]'])(
    'finds both passages when the model writes %s',
    (marks) => {
      const one = makeChunk('chk_aaaaaaaaaaaaaaaaaabc1234', 'first');
      const two = makeChunk('chk_bbbbbbbbbbbbbbbbbdef5678', 'second');
      const { shortIdMap } = formatChunksForPrompt([one, two]);
      expect(extractCitations(`It is so ${marks}.`, shortIdMap).map((citation) => citation.chunk_id)).toEqual([one.id, two.id]);
    },
  );

  it('ignores a passage that was not in the context, also next to one that was', () => {
    const { shortIdMap } = formatChunksForPrompt([makeChunk('chk_aaaaaaaaaaaaaaaaaabc1234', 'first')]);
    expect(extractCitations('It is so [abc1234, zzz9999].', shortIdMap)).toHaveLength(1);
  });
});
