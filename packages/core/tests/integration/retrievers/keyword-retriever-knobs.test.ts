import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';

import { createKeywordRetriever } from '../../../src/domain/retrievers/keyword-retriever.js';
import { RetrieverError } from '../../../src/domain/retrievers/types.js';
import { RetrieveParamsSchema } from '../../../src/contract/retrieval/retrieve-params.js';

/** Stub pool — should never be queried when the guard fires. */
function fakePool(): Pool {
  return { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) } as unknown as Pool;
}

describe('keyword retriever — M10 knob rejection (/review ARCH-M10-02)', () => {
  it('test_keyword_rejects_recency_bias', async () => {
    const r = createKeywordRetriever({ pool: fakePool() });
    const params = RetrieveParamsSchema.parse({ query: 'x', strategy: 'keyword', recency_bias: true });
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('test_keyword_rejects_max_chunks_per_document', async () => {
    const r = createKeywordRetriever({ pool: fakePool() });
    const params = RetrieveParamsSchema.parse({ query: 'x', strategy: 'keyword', max_chunks_per_document: 3 });
    await expect(r.retrieve(params)).rejects.toBeInstanceOf(RetrieverError);
  });

  it('test_keyword_unaffected_when_knobs_absent', async () => {
    const r = createKeywordRetriever({ pool: fakePool() });
    const params = RetrieveParamsSchema.parse({ query: 'x', strategy: 'keyword' });
    await expect(r.retrieve(params)).resolves.toEqual([]);
  });
});
