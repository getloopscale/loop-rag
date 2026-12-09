/**
 * v9-M3 T3.1 — the composition-root seam that makes the embedder breakers real.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.1
 *
 * Wiring-triad pillar (a) for the two embedding providers. Without this threading the
 * breaker is installed, tested and inert on the ingest path — and every unit test in
 * `openai-embedder.test.ts` / `cohere-embedder.test.ts` would still be green.
 */
import { BreakerOpenError, UNKNOWN_WORKSPACE } from 'looprag-core/resilience';
import type { BreakerRegistry, CircuitBreaker } from 'looprag-core/resilience';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { selectEmbedder } from './embedder-selection.js';

/** A circuit that is already open: it sheds without ever touching the vendor. */
const openBreaker: CircuitBreaker = {
  state: 'open',
  execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('embeddings', 'open')),
};

function spyRegistry(): { registry: BreakerRegistry; keys: [string, string][] } {
  const keys: [string, string][] = [];
  return {
    keys,
    registry: {
      for(provider: string, workspaceId: string): CircuitBreaker {
        keys.push([provider, workspaceId]);
        return openBreaker;
      },
    },
  };
}

describe('selectEmbedder — circuit-breaker registry threading (v9-M3 T3.1)', () => {
  // `createOpenAIEmbedder` validates `process.env.OPENAI_API_KEY` at CONSTRUCTION and
  // does not read the injected env, so selecting the OpenAI branch requires the real
  // variable to be present. The key is never used: the circuit sheds before any client
  // is built, which is also why no network call can happen here.
  let previousKey: string | undefined;
  beforeEach(() => {
    previousKey = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_API_KEY'] = 'sk-test-never-used';
  });
  afterEach(() => {
    if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = previousKey;
  });

  it('threads the registry into the OpenAI embedder', async () => {
    const { registry, keys } = spyRegistry();

    const embedder = selectEmbedder({ env: { OPENAI_API_KEY: 'sk-test-key' }, breakers: registry });

    // The circuit is open, so this rejects WITHOUT loading the optional `openai` peer
    // or opening a socket — which is why the assertion needs no API key.
    await expect(embedder.embed('hello')).rejects.toBeInstanceOf(BreakerOpenError);
    expect(keys).toEqual([['openai-embeddings', UNKNOWN_WORKSPACE]]);
  });

  it('threads the registry into the Cohere embedder', async () => {
    const { registry, keys } = spyRegistry();

    const embedder = selectEmbedder({
      env: { LOOPRAG_EMBEDDER_PROVIDER: 'cohere', COHERE_API_KEY: 'co-test-key' },
      breakers: registry,
    });

    await expect(embedder.embed('hello')).rejects.toBeInstanceOf(BreakerOpenError);
    expect(keys).toEqual([['cohere', UNKNOWN_WORKSPACE]]);
  });

  it('never guards the stub — it makes no external call', async () => {
    // Negative case. Guarding a local, deterministic, free computation would be
    // resilience theatre: a circuit that can never trip and can only add latency.
    const { registry, keys } = spyRegistry();

    const embedder = selectEmbedder({ env: {}, breakers: registry });
    const out = await embedder.embed('hello');

    expect(out.length).toBeGreaterThan(0);
    expect(keys).toEqual([]);
  });

  it('omitting the registry leaves the embedder unguarded — existing callers unchanged', () => {
    const embedder = selectEmbedder({ env: { OPENAI_API_KEY: 'sk-test-key' } });
    expect(embedder.provider).toBe('openai');
  });
});
