import type { Reranker } from 'looprag/rerankers';
import { describe, expect, it } from 'vitest';

import { selectReranker } from './reranker-selection.js';

const explicitReranker: Reranker = {
  provider: 'explicit-test',
  model: 'x',
  rerank: (_q, chunks) => Promise.resolve(chunks),
};

describe('selectReranker (T1.1)', () => {
  it('test_select_reranker_explicit_wins', () => {
    const r = selectReranker({ explicit: explicitReranker, env: { LOOPKNOWLEDGE_RERANKER: 'local' } });
    expect(r).toBe(explicitReranker);
  });

  it('test_select_reranker_env_local_returns_local', () => {
    const r = selectReranker({ env: { LOOPKNOWLEDGE_RERANKER: 'local' } });
    expect(r.provider).not.toBe('stub');
    expect(r.provider).toBe('local');
  });

  it('test_select_reranker_defaults_to_stub', () => {
    const r = selectReranker({ env: {} });
    expect(r.provider).toBe('stub');
  });
});
