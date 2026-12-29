import { describe, expect, it } from 'vitest';

import { furtherStrategy } from './further-strategy.js';

describe('furtherStrategy', () => {
  it('matches words as well as meaning, because a number has no meaning to search by', () => {
    const both = { further_strategy: 'hybrid', first_also_by_words: true };
    expect(furtherStrategy({})).toEqual(both);
    expect(furtherStrategy({ strategy: 'vector', recency_bias: false })).toEqual(both);
  });

  it.each([{ strategy: 'hybrid' as const }, { corrective: true }])(
    'adds no search by words to the first one with %o, which matches words itself or judges what it found',
    (request) => {
      expect(furtherStrategy(request)).toEqual({ further_strategy: 'hybrid' });
    },
  );

  it.each([{ strategy: 'keyword' as const }, { recency_bias: true }, { max_chunks_per_document: 2 }])(
    'keeps the search of the question with %o, which the hybrid search does not have',
    (request) => {
      expect(furtherStrategy(request)).toEqual({});
    },
  );
});
