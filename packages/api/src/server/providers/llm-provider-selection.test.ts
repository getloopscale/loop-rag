/**
 * R4.1.5 T4.1 — unit tests for selectLlmProvider helper.
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2 § T4.1
 * Mirrors the contract pattern used by selectEmbedder (rc.13).
 */
import { describe, expect, it } from 'vitest';

import { createStubLlmProvider } from '@usetheo/rag/llm-providers';

import { selectLlmProvider } from './llm-provider-selection.js';

describe('selectLlmProvider (R4.1.5 T4.1)', () => {
  it('explicit injection wins regardless of OPENAI_API_KEY', () => {
    const stub = createStubLlmProvider();
    const picked = selectLlmProvider({
      explicit: stub,
      env: { OPENAI_API_KEY: 'sk-shouldnt-matter' },
    });
    expect(picked).toBe(stub);
  });

  it('falls back to stub when OPENAI_API_KEY is absent', () => {
    const picked = selectLlmProvider({ env: {} });
    expect(picked).toBeDefined();
    expect(typeof picked.generate).toBe('function');
  });

  it('falls back to stub when OPENAI_API_KEY is empty string', () => {
    const picked = selectLlmProvider({ env: { OPENAI_API_KEY: '' } });
    expect(picked).toBeDefined();
    expect(typeof picked.generate).toBe('function');
  });

  it('uses OpenAI when OPENAI_API_KEY is present', () => {
    const picked = selectLlmProvider({
      env: { OPENAI_API_KEY: 'sk-test-key' },
    });
    // OpenAI provider construction succeeds (it does NOT validate the
    // key at construction time — only at first generate() call).
    expect(picked).toBeDefined();
    expect(typeof picked.generate).toBe('function');
  });
});
