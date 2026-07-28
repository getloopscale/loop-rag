import { describe, expect, it } from 'vitest';

import type { LlmProvider, LlmResponse } from '../llm-providers/types.js';

import { createLlmQueryRewriter } from './llm-query-rewriter.js';
import { createStubQueryRewriter } from './stub-query-rewriter.js';
import { QueryRewriterError } from './types.js';

function fakeLlm(text: string): LlmProvider {
  return { generate: (): Promise<LlmResponse> => Promise.resolve({ text, finishReason: 'stop' }) };
}

describe('createLlmQueryRewriter (M1)', () => {
  it('test_llm_rewriter_returns_trimmed_rewrite', async () => {
    const r = createLlmQueryRewriter(fakeLlm('  What is the capital of France?  '));
    expect(await r.rewrite('tell me about it')).toBe('What is the capital of France?');
  });

  it('test_llm_rewriter_throws_on_empty', async () => {
    const r = createLlmQueryRewriter(fakeLlm('   '));
    await expect(r.rewrite('q')).rejects.toBeInstanceOf(QueryRewriterError);
  });

  it('threads the abort signal to generate', async () => {
    let seen: AbortSignal | undefined;
    const llm: LlmProvider = {
      generate: (_m, opts): Promise<LlmResponse> => {
        seen = opts?.signal;
        return Promise.resolve({ text: 'q2', finishReason: 'stop' });
      },
    };
    const ac = new AbortController();
    await createLlmQueryRewriter(llm).rewrite('q', { signal: ac.signal });
    expect(seen).toBe(ac.signal);
  });

  it('threads the tenant to generate so the circuit is keyed per workspace (review F-wire-3)', async () => {
    // Without this, the rewrite call resolved the shared `openai:__unknown__` circuit
    // while the main completion resolved a per-tenant one — so one noisy tenant could
    // open the shared circuit and deny rewrites to EVERY tenant. That is verbatim the
    // counter-example ADR D2 rejects.
    let seen: string | undefined;
    const llm: LlmProvider = {
      generate: (_m, opts): Promise<LlmResponse> => {
        seen = opts?.workspaceId;
        return Promise.resolve({ text: 'q2', finishReason: 'stop' });
      },
    };
    await createLlmQueryRewriter(llm).rewrite('q', { workspaceId: 'ws_tenant_a' });
    expect(seen).toBe('ws_tenant_a');
  });
});

describe('createStubQueryRewriter (M1)', () => {
  it('test_stub_rewriter_returns_configured', async () => {
    expect(await createStubQueryRewriter({ rewritten: 'fixed q' }).rewrite('q')).toBe('fixed q');
  });
});
