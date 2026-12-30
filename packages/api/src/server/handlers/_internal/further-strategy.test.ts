import { describe, expect, it } from 'vitest';

import { furtherStrategy } from './further-strategy.js';

describe('furtherStrategy', () => {
  it('matches words as well as meaning, because a number has no meaning to search by', () => {
    expect(furtherStrategy({})).toEqual({ further_strategy: 'hybrid' });
    expect(furtherStrategy({ strategy: 'vector' })).toEqual({ further_strategy: 'hybrid' });
  });

  it('keeps the search by words of a caller who chose it', () => {
    expect(furtherStrategy({ strategy: 'keyword' })).toEqual({});
  });
});
