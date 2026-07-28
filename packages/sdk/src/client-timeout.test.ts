/**
 * v9-M3 T0.3 — `@usetheo/rag-sdk` default request timeout.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T0.3
 *
 * `buildRequest` populated `init.signal` ONLY when the caller supplied one
 * (`client.ts:145`), so an SDK call against an unresponsive server waited on the
 * transport default (undici, 300s). `@usetheo/rag-mcp` never supplies a signal of
 * its own and delegates every tool call to `RagClient`, so it inherits this fix
 * rather than needing one of its own.
 */
import { describe, expect, it, vi } from 'vitest';

import { RagClient, type FetchLike } from './client.js';
import { RagConnectionError, RagUserAbortError } from './errors.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const NO_SLEEP = { sleep: async (): Promise<void> => undefined, random: (): number => 0 };

describe('RagClient default request timeout (v9-M3 T0.3)', () => {
  it('test_sdk_applies_default_timeout_signal_when_caller_supplies_none', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });

    const { init } = c.buildRequest('GET', '/v1/collections');

    expect(init.signal).toBeDefined();
    expect(init.signal?.aborted).toBe(false);
  });

  /** A transport that never responds and rejects with the signal's OWN `reason`
   * when aborted — which is what undici does. Rejecting with a hand-made
   * `AbortError` instead would make every abort look identical and hide the very
   * distinction the two tests below exist to pin. */
  function rejectWithAbortReason(signal: AbortSignal | null | undefined): Error {
    const reason: unknown = signal?.reason;
    return reason instanceof Error ? reason : new Error(String(reason));
  }

  function hangingFetch(): FetchLike {
    return async (_u, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(rejectWithAbortReason(init.signal)), { once: true });
      });
  }

  it('test_sdk_caller_supplied_signal_still_aborts_the_request', async () => {
    const ac = new AbortController();
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch: hangingFetch(), retryDeps: NO_SLEEP });

    const inflight = c.get('/v1/collections', { signal: ac.signal });
    ac.abort();

    // A user abort is deliberate → typed as such, and NOT retried.
    await expect(inflight).rejects.toBeInstanceOf(RagUserAbortError);
  });

  it('test_sdk_default_timeout_aborts_an_unresponsive_server_as_a_retryable_failure', async () => {
    const c = new RagClient({
      apiKey: 'sk-x', baseURL: 'http://h', fetch: hangingFetch(), timeoutMs: 5, maxRetries: 0, retryDeps: NO_SLEEP,
    });

    // `AbortSignal.timeout` aborts with a `TimeoutError`, not an `AbortError`, so a
    // timeout is classified as a CONNECTION failure — which `shouldRetry` treats as
    // retryable. That is the correct split: the server not answering in time is
    // transient; the caller cancelling is not (`error-handling.md § 2`).
    await expect(c.get('/v1/collections')).rejects.toBeInstanceOf(RagConnectionError);
  });

  it('test_sdk_timeout_is_retried_while_a_user_abort_is_not', async () => {
    let attempts = 0;
    const fetch: FetchLike = async (_u, init) => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise<Response>((_r, reject) => {
          init?.signal?.addEventListener('abort', () => reject(rejectWithAbortReason(init.signal)), { once: true });
        });
      }
      return json({ ok: true });
    };
    const c = new RagClient({
      apiKey: 'sk-x', baseURL: 'http://h', fetch, timeoutMs: 5, maxRetries: 2, retryDeps: NO_SLEEP,
    });

    await expect(c.get('/v1/collections')).resolves.toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it('test_sdk_rejects_non_positive_timeout_at_construction', () => {
    // Negative case (`testing.md § 4.1`): the specific typed error AND a message
    // naming the option — not merely "it throws". A silent coercion to 0 would
    // abort every request instantly (`error-handling.md § 2`: no magic values).
    for (const bad of [0, -1, Number.NaN]) {
      expect(() => new RagClient({ apiKey: 'sk-x', timeoutMs: bad })).toThrow(/timeoutMs/);
    }
    expect(() => new RagClient({ apiKey: 'sk-x', timeoutMs: 0 })).toThrow(TypeError);
  });

  it('test_sdk_streaming_request_is_not_bounded_by_the_default_timeout', () => {
    // A long, healthy SSE stream must not be truncated by a per-request ceiling.
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', timeoutMs: 5 });

    const { init } = c.buildRequest('POST', '/v1/answers/stream', {
      body: { question: 'q', collection_id: 'col_1' },
      timeoutMs: null,
    });

    expect(init.signal).toBeUndefined();
  });

  it('test_sdk_streaming_resource_opts_out_of_the_default_timeout', async () => {
    // The exclusion must be wired at the real call site, not only available as an
    // option — otherwise `answers.stream` truncates at the default.
    const seen: (AbortSignal | undefined | null)[] = [];
    const fetch: FetchLike = async (_u, init) => {
      seen.push(init?.signal);
      return new Response('event: done\ndata: {}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      });
    };
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch, timeoutMs: 5 });

    for await (const _ of c.answers.stream({ question: 'q', collection_id: 'col_1' })) { /* drain */ }

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeUndefined();
  });

  it('test_sdk_streaming_still_honours_a_caller_supplied_signal', async () => {
    // Opting out of the DEFAULT must not opt out of explicit caller cancellation.
    const seen: (AbortSignal | undefined | null)[] = [];
    const fetch: FetchLike = async (_u, init) => {
      seen.push(init?.signal);
      return new Response('event: done\ndata: {}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      });
    };
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch, timeoutMs: 5 });
    const ac = new AbortController();

    for await (const _ of c.answers.stream({ question: 'q', collection_id: 'col_1' }, { signal: ac.signal })) { /* drain */ }

    expect(seen[0]).toBe(ac.signal);
  });

  it('test_sdk_each_retry_attempt_gets_a_fresh_timeout_signal', async () => {
    // A signal SHARED across attempts would make attempt 2 start already-expired.
    // Reference inequality is what pins it; a bare count cannot see this.
    const signals: (AbortSignal | undefined | null)[] = [];
    let n = 0;
    const fetch: FetchLike = async (_u, init) => {
      signals.push(init?.signal);
      n += 1;
      return n === 1 ? json({ error: 'boom' }, 500) : json({ ok: true });
    };
    const c = new RagClient({
      apiKey: 'sk-x', baseURL: 'http://h', fetch, maxRetries: 2, retryDeps: NO_SLEEP,
    });

    await c.get('/v1/collections');

    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeDefined();
    expect(signals[1]).toBeDefined();
    expect(signals[0]).not.toBe(signals[1]);
  });

  it('test_sdk_default_timeout_is_documented_and_positive', () => {
    const c = new RagClient({ apiKey: 'sk-x' });
    expect(c.timeoutMs).toBeGreaterThan(0);
  });

  // --- Concurrency (plan § T0.3 Concurrency tests) ---------------------------

  it('aborting the caller signal propagates through the merge to the in-flight fetch', async () => {
    // Parent-cancels-child: the merged signal the transport sees must observe the
    // caller's abort, not just the client's own timeout.
    const ac = new AbortController();
    let observed: AbortSignal | undefined;
    const fetch: FetchLike = async (_u, init) => {
      observed = init?.signal ?? undefined;
      await new Promise((_r, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })), { once: true });
      });
      return json({});
    };
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch, retryDeps: NO_SLEEP });

    const inflight = c.get('/v1/collections', { signal: ac.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(observed).toBeDefined());
    ac.abort();
    await inflight;

    expect(observed).not.toBe(ac.signal); // merged, not passed through raw
    expect(observed?.aborted).toBe(true); // yet it observed the caller's abort
  });
});
