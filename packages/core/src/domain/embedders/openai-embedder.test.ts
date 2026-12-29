/**
 * v9-M3 T3.1 — the OpenAI embeddings adapter routed through the breaker.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.1
 *
 * This file is new: `openai-embedder.ts` had no co-located unit test, only the
 * table-driven `openai-tables.test.ts`, the v6 smoke and the absent-peer suite. The
 * behaviour added here (breaker routing, one in-call attempt, batch failure surfacing)
 * is exactly the kind that would otherwise be covered only through the worker.
 */
import { describe, expect, it } from 'vitest';

import {
  BreakerOpenError,
  UNKNOWN_WORKSPACE,
  type BreakerRegistry,
  type CircuitBreaker,
} from '../resilience/index.js';

import { createOpenAIEmbedder, type OpenAIEmbedClient } from './openai-embedder.js';

function vec(n: number): number[] {
  return Array.from({ length: 1536 }, () => n);
}

/** A vendor double that records how often the OpenAI embeddings endpoint was contacted. */
function fakeClient(impl: () => Promise<{ data: { embedding: number[] }[] }>): {
  client: OpenAIEmbedClient;
  calls: () => number;
  signals: (AbortSignal | undefined)[];
} {
  let calls = 0;
  const signals: (AbortSignal | undefined)[] = [];
  return {
    calls: () => calls,
    signals,
    client: {
      embeddings: {
        create: (_body, options): Promise<{ data: { embedding: number[] }[] }> => {
          calls += 1;
          signals.push(options?.signal);
          return impl();
        },
      },
    },
  };
}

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

describe('createOpenAIEmbedder — circuit breaker wiring (v9-M3 T3.1)', () => {
  it('test_openai_embedder_routes_through_the_injected_wrapper', async () => {
    const guard = countingBreaker();
    const { registry, keys } = spyRegistry(guard.breaker);
    const { client } = fakeClient(() => Promise.resolve({ data: [{ embedding: vec(0.1) }] }));
    const e = createOpenAIEmbedder({ client, breakers: registry });

    await e.embed('hello');

    expect(guard.calls).toBe(1);
    // Embeddings get their OWN circuit, separate from the chat completions one: they are
    // a different endpoint with a different failure profile, and a chat brownout must
    // not stop ingest (nor the reverse).
    expect(keys).toEqual([['openai-embeddings', UNKNOWN_WORKSPACE]]);
  });

  it('defaults to pass-through when no registry is injected', async () => {
    const { client, calls } = fakeClient(() => Promise.resolve({ data: [{ embedding: vec(0.2) }] }));
    const e = createOpenAIEmbedder({ client });

    const out = await e.embed('hello');

    expect(out).toHaveLength(1536);
    expect(calls()).toBe(1);
  });

  it('test_openai_embedder_makes_at_most_its_declared_upstream_attempts', async () => {
    // ADR D5: the in-call retry layer is gone; the vendor SDK's own 3 attempts are the
    // only multiplier left. With an injected client there is no vendor layer at all, so
    // the number this asserts is OUR layer — and it must be exactly one.
    const { client, calls } = fakeClient(() =>
      Promise.reject(Object.assign(new Error('brownout'), { status: 503 })),
    );
    const e = createOpenAIEmbedder({ client });

    await expect(e.embed('hello')).rejects.toThrow('brownout');

    expect(calls()).toBe(1);
  });

  it('still forwards the caller signal to the vendor — the deadline seam must survive', async () => {
    const { client, signals } = fakeClient(() => Promise.resolve({ data: [{ embedding: vec(0.3) }] }));
    const e = createOpenAIEmbedder({ client });
    const ac = new AbortController();

    await e.embed('hello', { signal: ac.signal });

    expect(signals[0]).toBe(ac.signal);
  });

  it('test_openai_embedder_batch_surfaces_breaker_rejection_as_a_batch_failure', async () => {
    // NEGATIVE case, and the one that matters for ingest: a shed batch must REJECT, not
    // return a shorter array. A silently short batch would persist fewer vectors than
    // chunks and the document would look ingested while being partly unsearchable —
    // a corruption no error would ever announce.
    const { client, calls } = fakeClient(() => Promise.resolve({ data: [] }));
    const { registry } = spyRegistry({
      state: 'open',
      execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('openai-embeddings', 'open')),
    });
    const e = createOpenAIEmbedder({ client, breakers: registry });

    const outcome = await e.embedBatch(['a', 'b', 'c']).then(
      (v) => ({ resolved: v }),
      (err: unknown) => ({ rejected: err }),
    );

    expect(outcome).not.toHaveProperty('resolved');
    expect((outcome as { rejected: unknown }).rejected).toBeInstanceOf(BreakerOpenError);
    expect(calls()).toBe(0);
  });
});

describe('createOpenAIEmbedder: a large document', () => {
  /** Counts one token for each character, and answers each text with its own number. */
  function numbered(): { embedder: ReturnType<typeof createOpenAIEmbedder>; requests: string[][] } {
    const requests: string[][] = [];
    const client: OpenAIEmbedClient = {
      embeddings: {
        create: ({ input }) => {
          requests.push(input);
          return Promise.resolve({ data: input.map((text) => ({ embedding: [Number.parseInt(text, 10)] })) });
        },
      },
    };
    const tokenizer = {
      encode: (text: string) => Array.from(text, (_, index) => index),
      decode: (tokens: number[]) => 'x'.repeat(tokens.length),
    };
    return { embedder: createOpenAIEmbedder({ client, tokenizer }), requests };
  }

  it('sends no more than 2,048 texts in a request, and keeps their order', async () => {
    const { embedder, requests } = numbered();
    const vectors = await embedder.embedBatch(Array.from({ length: 5000 }, (_, index) => String(index)));
    expect(requests.map((texts) => texts.length)).toEqual([2048, 2048, 904]);
    expect(vectors.map(([first]) => first)).toEqual(Array.from({ length: 5000 }, (_, index) => index));
  });

  it('sends no more than 300,000 tokens in a request', async () => {
    const { embedder, requests } = numbered();
    await embedder.embedBatch(Array.from({ length: 101 }, (_, index) => String(index).padEnd(6000, ' ')));
    expect(requests.map((texts) => texts.length)).toEqual([50, 50, 1]);
  });
});
