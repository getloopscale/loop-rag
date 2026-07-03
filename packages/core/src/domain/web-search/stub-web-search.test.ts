import { describe, expect, it } from 'vitest';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import { createStubWebSearch } from './stub-web-search.js';

const chunk: ScoredChunk = {
  id: 'chk_aaaaaaaaaaaaaaaaaaaaaaaa',
  text: 'web result',
  score: 0.9,
  index: -1,
  metadata: { source: 'web', url: 'https://u' },
  document_id: 'web',
  document_name: 'https://u',
  document_metadata: {},
  links: {},
  content_type: 'text',
};

describe('createStubWebSearch', () => {
  it('stub_returns_configured_chunks', async () => {
    const ws = createStubWebSearch({ chunks: [chunk] });
    await expect(ws.search('q')).resolves.toEqual([chunk]);
  });

  it('stub_defaults_to_empty', async () => {
    const ws = createStubWebSearch();
    await expect(ws.search('q')).resolves.toEqual([]);
  });
});
