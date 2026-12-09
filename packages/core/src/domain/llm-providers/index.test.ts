import { describe, expect, it } from 'vitest';

import {
  createOpenAILlmProvider,
  createStubLlmProvider,
  LlmProviderError,
} from 'looprag-core/llm-providers';

describe('looprag-core/llm-providers subpath barrel (R1.5 T1.4)', () => {
  it('smoke_subpath_resolves_5_named_exports', () => {
    expect(typeof createStubLlmProvider).toBe('function');
    expect(typeof createOpenAILlmProvider).toBe('function');
    expect(typeof LlmProviderError).toBe('function');
    expect(new LlmProviderError('x')).toBeInstanceOf(Error);
  });

  it('smoke_createStubLlmProvider_zero_dep_construction', () => {
    const p = createStubLlmProvider();
    expect(p.generate).toBeDefined();
  });
});
