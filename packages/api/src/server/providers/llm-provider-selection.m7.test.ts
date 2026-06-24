/**
 * M7 multi-provider — selectLlmProvider Anthropic branch.
 * Mocks the provider factories so the test asserts WHICH branch is taken
 * (env routing), independent of real SDK construction.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('looprag/llm-providers', () => ({
  createAnthropicLlmProvider: vi.fn(() => ({ tag: 'anthropic', generate: vi.fn() })),
  createOpenAILlmProvider: vi.fn(() => ({ tag: 'openai', generate: vi.fn() })),
  createStubLlmProvider: vi.fn(() => ({ tag: 'stub', generate: vi.fn() })),
}));

import { selectLlmProvider } from './llm-provider-selection.js';

const tag = (p: unknown): string => (p as { tag: string }).tag;

describe('selectLlmProvider — M7 Anthropic branch', () => {
  it('selects Anthropic when LOOPKNOWLEDGE_LLM_PROVIDER=anthropic and ANTHROPIC_API_KEY is set', () => {
    const picked = selectLlmProvider({
      env: { LOOPKNOWLEDGE_LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-oai' },
    });
    expect(tag(picked)).toBe('anthropic');
  });

  it('falls back to OpenAI (default preserved) when LOOPKNOWLEDGE_LLM_PROVIDER is unset', () => {
    const picked = selectLlmProvider({ env: { OPENAI_API_KEY: 'sk-oai', ANTHROPIC_API_KEY: 'sk-ant' } });
    expect(tag(picked)).toBe('openai');
  });

  it('falls back to OpenAI when anthropic is requested but ANTHROPIC_API_KEY is missing', () => {
    const picked = selectLlmProvider({ env: { LOOPKNOWLEDGE_LLM_PROVIDER: 'anthropic', OPENAI_API_KEY: 'sk-oai' } });
    expect(tag(picked)).toBe('openai');
  });

  it('explicit injection wins over the anthropic env branch', () => {
    const explicit = { tag: 'explicit', generate: vi.fn() } as never;
    const picked = selectLlmProvider({
      explicit,
      env: { LOOPKNOWLEDGE_LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant' },
    });
    expect(picked).toBe(explicit);
  });
});
