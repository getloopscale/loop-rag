/**
 * R4.1.5 T4.1 — unit tests for selectLlmProvider helper.
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2 § T4.1
 * Mirrors the contract pattern used by selectEmbedder (rc.13).
 */
import { BreakerOpenError, UNKNOWN_WORKSPACE } from 'looprag-core/resilience';
import type { BreakerRegistry, CircuitBreaker } from 'looprag-core/resilience';
import { describe, expect, it } from 'vitest';

import { createStubLlmProvider } from 'looprag-core/llm-providers';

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

/**
 * v9-M3 T2.2 — the composition-root seam that makes the breaker a PRODUCTION caller.
 *
 * This is wiring-triad pillar (a). T2.1 shipped the breaker with no production caller by
 * design; if the registry never reaches the provider the whole substrate is inert, and
 * every adapter-level test in `breaker-registry.test.ts` would still be green.
 */
describe('selectLlmProvider — circuit-breaker registry threading (v9-M3 T2.2)', () => {
  /** A breaker that is already open: it sheds without ever touching the vendor. */
  const openBreaker: CircuitBreaker = {
    state: 'open',
    execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('openai', 'open')),
  };

  it('threads the registry into the OpenAI provider, which resolves the key per call', async () => {
    const keys: [string, string][] = [];
    const registry: BreakerRegistry = {
      for(provider: string, workspaceId: string): CircuitBreaker {
        keys.push([provider, workspaceId]);
        return openBreaker;
      },
    };

    const picked = selectLlmProvider({ env: { OPENAI_API_KEY: 'sk-test-key' }, breakers: registry });

    // The circuit is open, so this rejects WITHOUT loading the `openai` module or
    // opening a socket — which is exactly why this assertion needs no API key.
    await expect(picked.generate([{ role: 'user', content: 'x' }], { workspaceId: 'ws_1' })).rejects.toBeInstanceOf(
      BreakerOpenError,
    );

    expect(keys).toEqual([['openai', 'ws_1']]);
  });

  it('untenanted traffic resolves the single shared circuit', async () => {
    const keys: [string, string][] = [];
    const registry: BreakerRegistry = {
      for(provider: string, workspaceId: string): CircuitBreaker {
        keys.push([provider, workspaceId]);
        return openBreaker;
      },
    };

    const picked = selectLlmProvider({ env: { OPENAI_API_KEY: 'sk-test-key' }, breakers: registry });
    await expect(picked.generate([{ role: 'user', content: 'x' }])).rejects.toBeInstanceOf(BreakerOpenError);

    expect(keys).toEqual([['openai', UNKNOWN_WORKSPACE]]);
  });

  it('omitting the registry leaves the provider unguarded — existing callers unchanged', () => {
    const picked = selectLlmProvider({ env: { OPENAI_API_KEY: 'sk-test-key' } });
    expect(typeof picked.generate).toBe('function');
  });
});
