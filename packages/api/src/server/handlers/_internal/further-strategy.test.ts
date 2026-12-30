import { describe, expect, it } from 'vitest';

import { furtherStrategy } from './further-strategy.js';

describe('furtherStrategy', () => {
  it('matches words as well as meaning, because a number has no meaning to search by', () => {
    expect(furtherStrategy({})).toEqual({ further_strategy: 'hybrid' });
    expect(furtherStrategy({ strategy: 'vector', recency_bias: false })).toEqual({ further_strategy: 'hybrid' });
  });

  it.each([{ strategy: 'keyword' as const }, { recency_bias: true }, { max_chunks_per_document: 2 }])(
    'keeps the search of the question with %o, which the hybrid search does not have',
    (request) => {
      expect(furtherStrategy(request)).toEqual({});
    },
  );
});
