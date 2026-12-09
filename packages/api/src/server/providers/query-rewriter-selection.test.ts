import { describe, expect, it } from 'vitest';

import type { QueryRewriter } from 'looprag-core/query-rewriter';
import type { LlmProvider, LlmResponse } from 'looprag-core/llm-providers';

import { selectQueryRewriter } from './query-rewriter-selection.js';

const fakeLlm: LlmProvider = {
  generate: (): Promise<LlmResponse> => Promise.resolve({ text: 'q2', finishReason: 'stop' }),
};

describe('selectQueryRewriter (M1)', () => {
  it('test_select_query_rewriter_explicit_wins', () => {
    const explicit: QueryRewriter = { rewrite: () => Promise.resolve('x') };
    expect(selectQueryRewriter({ explicit, llmProvider: fakeLlm })).toBe(explicit);
  });

  it('test_select_query_rewriter_default_builds_llm', () => {
    const r = selectQueryRewriter({ llmProvider: fakeLlm });
    expect(r).toBeDefined();
    expect(typeof r!.rewrite).toBe('function');
  });

  it('returns undefined when no explicit and no llmProvider', () => {
    expect(selectQueryRewriter({})).toBeUndefined();
  });
});
