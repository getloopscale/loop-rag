import type { Reranker } from 'looprag-core/rerankers';
import { describe, expect, it } from 'vitest';

import { selectReranker } from './reranker-selection.js';

const explicitReranker: Reranker = {
  provider: 'explicit-test',
  model: 'x',
  rerank: (_q, chunks) => Promise.resolve(chunks),
};

describe('selectReranker (T1.1)', () => {
  it('test_select_reranker_explicit_wins', () => {
    const r = selectReranker({ explicit: explicitReranker, env: { LOOPRAG_RERANKER: 'local' } });
    expect(r).toBe(explicitReranker);
  });

  it('test_select_reranker_env_local_returns_local', () => {
    const r = selectReranker({ env: { LOOPRAG_RERANKER: 'local' } });
    expect(r?.provider).toBe('local');
  });

  it('has none when nobody asked for one', () => {
    expect(selectReranker({ env: {} })).toBeUndefined();
  });
});
