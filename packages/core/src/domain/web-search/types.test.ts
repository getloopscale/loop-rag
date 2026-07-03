import { describe, expect, it } from 'vitest';

import type { WebSearch } from './types.js';
import { WebSearchError } from './types.js';

describe('WebSearchError', () => {
  it('web_search_error_carries_name_and_cause', () => {
    const cause = new Error('boom');
    const err = new WebSearchError('web search failed', cause);
    expect(err.name).toBe('WebSearchError');
    expect(err.cause).toBe(cause);
    expect(err).toBeInstanceOf(Error);
  });
});

describe('WebSearch port', () => {
  it('a_stub_conforms_to_WebSearch', async () => {
    const stub: WebSearch = {
      search: () => Promise.resolve([]),
    };
    await expect(stub.search('q')).resolves.toEqual([]);
  });
});
