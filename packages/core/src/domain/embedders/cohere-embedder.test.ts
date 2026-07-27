import { describe, expect, it } from 'vitest';

import {
  BreakerOpenError,
  UNKNOWN_WORKSPACE,
  type BreakerRegistry,
  type CircuitBreaker,
} from '../resilience/index.js';

import { createCohereEmbedder, type CohereEmbedClient } from './cohere-embedder.js';
import { EmbedderError } from './types.js';

/** Fake Cohere v2 client recording the embed params + returning fixed vectors. */
function fakeClient(vectorsPerCall: number[][] = [[0.1, 0.2]]): {
  client: CohereEmbedClient;
  calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  const client: CohereEmbedClient = {
    embed: (params) => {
      calls.push(params);
      return Promise.resolve({ embeddings: { float: vectorsPerCall } });
    },
  };
  return { client, calls };
}

describe('createCohereEmbedder', () => {
  it('exposes provider "cohere" and the resolved model', () => {
    const { client } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client, model: 'embed-english-v3.0' });
    expect(e.provider).toBe('cohere');
    expect(e.model).toBe('embed-english-v3.0');
  });

  it('embed (query) uses inputType search_query (EC-4)', async () => {
    const { client, calls } = fakeClient([[0.1, 0.2]]);
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const vec = await e.embed('capital of France?');
    expect(calls[0]!['inputType']).toBe('search_query');
    expect(calls[0]!['texts']).toEqual(['capital of France?']);
    expect(vec).toEqual([0.1, 0.2]);
  });

  it('embedBatch (documents) uses inputType search_document (EC-4)', async () => {
    const { client, calls } = fakeClient([[0.1, 0.2], [0.3, 0.4]]);
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const vecs = await e.embedBatch(['doc a', 'doc b']);
    expect(calls[0]!['inputType']).toBe('search_document');
    expect(calls[0]!['texts']).toEqual(['doc a', 'doc b']);
    expect(vecs).toEqual([[0.1, 0.2], [0.3, 0.4]]);
  });

  it('requests float embedding types', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    await e.embed('q');
    expect(calls[0]!['embeddingTypes']).toEqual(['float']);
  });

  it('defaults to embed-v4.0 and sends outputDimension 1536 to match the schema (F-arch HIGH)', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    expect(e.model).toBe('embed-v4.0');
    await e.embed('q');
    expect(calls[0]!['outputDimension']).toBe(1536);
  });

  it('honors a custom dimensions option', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client, dimensions: 1024 });
    await e.embed('q');
    expect(calls[0]!['outputDimension']).toBe(1024);
  });

  it('throws EmbedderError when a batch exceeds the 96-text limit', async () => {
    const { client } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const tooMany = Array.from({ length: 97 }, (_, i) => `t${i}`);
    await expect(e.embedBatch(tooMany)).rejects.toBeInstanceOf(EmbedderError);
  });

  it('returns [] for an empty batch without calling the client', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    expect(await e.embedBatch([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('wraps a client error in EmbedderError', async () => {
    const client: CohereEmbedClient = { embed: () => Promise.reject(new Error('boom')) };
    const e = createCohereEmbedder({ apiKey: 'k', client });
    await expect(e.embed('q')).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws EmbedderError when the response is missing float embeddings', async () => {
    const client: CohereEmbedClient = { embed: () => Promise.resolve({ embeddings: {} }) };
    const e = createCohereEmbedder({ apiKey: 'k', client });
    await expect(e.embed('q')).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws EmbedderError on count mismatch (defensive guard)', async () => {
    const client: CohereEmbedClient = {
      embed: () => Promise.resolve({ embeddings: { float: [[0.1]] } }),
    };
    const e = createCohereEmbedder({ apiKey: 'k', client });
    await expect(e.embedBatch(['a', 'b'])).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws when apiKey is missing and no client is injected', () => {
    expect(() => createCohereEmbedder({ apiKey: '' })).toThrow(EmbedderError);
  });
});

/**
 * v9-M3 T3.1 — the Cohere embeddings adapter routed through the breaker.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.1
 *
 * Q3 of the plan asked whether `cohere-ai` implements its own retry at all. It does —
 * `core/fetcher/requestWithRetries.js`, 2 retries by default, and it is the ONLY one of
 * the three vendor SDKs that CAPS `Retry-After` (at 60 s). So the vendor layer is kept
 * here for the same reason as the other two, with one extra: it is the best of them.
 */
describe('createCohereEmbedder — circuit breaker wiring (v9-M3 T3.1)', () => {
  function spyRegistry(breaker: CircuitBreaker): { registry: BreakerRegistry; keys: [string, string][] } {
    const keys: [string, string][] = [];
    return {
      keys,
      registry: {
        for(provider: string, workspaceId: string): CircuitBreaker {
          keys.push([provider, workspaceId]);
          return breaker;
        },
      },
    };
  }

  function countingBreaker(): { breaker: CircuitBreaker; calls: number } {
    const state = {
      calls: 0,
      breaker: {
        state: 'closed' as const,
        execute<T>(fn: (s: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
          state.calls += 1;
          return fn(signal ?? new AbortController().signal);
        },
      },
    };
    return state;
  }

  const okResponse = { embeddings: { float: [[0.1, 0.2]] } };

  it('test_cohere_embedder_routes_through_the_injected_wrapper', async () => {
    const guard = countingBreaker();
    const { registry, keys } = spyRegistry(guard.breaker);
    const client: CohereEmbedClient = { embed: () => Promise.resolve(okResponse) };
    const e = createCohereEmbedder({ apiKey: 'k', client, breakers: registry });

    await e.embed('q');

    expect(guard.calls).toBe(1);
    expect(keys).toEqual([['cohere', UNKNOWN_WORKSPACE]]);
  });

  it('defaults to pass-through when no registry is injected', async () => {
    const client: CohereEmbedClient = { embed: () => Promise.resolve(okResponse) };
    const e = createCohereEmbedder({ apiKey: 'k', client });

    expect(await e.embed('q')).toEqual([0.1, 0.2]);
  });

  it('test_cohere_embedder_makes_at_most_its_declared_upstream_attempts', async () => {
    let calls = 0;
    const client: CohereEmbedClient = {
      embed: () => {
        calls += 1;
        return Promise.reject(Object.assign(new Error('brownout'), { statusCode: 503 }));
      },
    };
    const e = createCohereEmbedder({ apiKey: 'k', client });

    await expect(e.embed('q')).rejects.toBeInstanceOf(EmbedderError);

    expect(calls).toBe(1);
  });

  it('still forwards the caller signal to the vendor — the deadline seam must survive', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const client: CohereEmbedClient = {
      embed: (_p: Record<string, unknown>, o?: { abortSignal?: AbortSignal }) => {
        seen.push(o?.abortSignal);
        return Promise.resolve(okResponse);
      },
    };
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const ac = new AbortController();

    await e.embed('q', { signal: ac.signal });

    expect(seen[0]).toBe(ac.signal);
  });

  it('a shed batch REJECTS rather than returning a silently short array', async () => {
    // Same negative case as the OpenAI embedder: a short batch would persist fewer
    // vectors than chunks and announce nothing.
    let calls = 0;
    const client: CohereEmbedClient = {
      embed: () => {
        calls += 1;
        return Promise.resolve(okResponse);
      },
    };
    const { registry } = spyRegistry({
      state: 'open',
      execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('cohere', 'open')),
    });
    const e = createCohereEmbedder({ apiKey: 'k', client, breakers: registry });

    await expect(e.embedBatch(['a', 'b'])).rejects.toBeInstanceOf(BreakerOpenError);
    expect(calls).toBe(0);
  });
});
