import { describe, expect, it, vi } from 'vitest';

import { RagClient, type FetchLike } from './client.js';
import { InternalServerError, RagConnectionError, RagUserAbortError } from './errors.js';
import { computeDelay, parseRetryAfter, type RetryDeps } from './retry.js';

function seqFetch(responses: (() => Response)[]): { fetch: FetchLike; count: () => number } {
  let i = 0;
  const fetch: FetchLike = async () => {
    const make = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return make();
  };
  return { fetch, count: () => i };
}

function fakeDeps(): { deps: RetryDeps; delays: number[] } {
  const delays: number[] = [];
  const deps: RetryDeps = {
    sleep: vi.fn(async (s: number) => {
      delays.push(s);
    }),
    random: () => 1, // deterministic: jitter factor = 1 - 1*0.25 = 0.75
  };
  return { deps, delays };
}

const ok = (): Response => new Response(JSON.stringify({ ok: true }), { status: 200 });
const err = (status: number, headers?: Record<string, string>): (() => Response) =>
  () => new Response(JSON.stringify({ error: 'x' }), { status, ...(headers ? { headers } : {}) });

describe('retry policy (T1.4, ADR D4)', () => {
  it('test_retries_429_then_succeeds', async () => {
    const { fetch, count } = seqFetch([err(429), ok]);
    const { deps } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await expect(c.get('/v1/x')).resolves.toEqual({ ok: true });
    expect(count()).toBe(2); // one retry
  });

  it('test_retries_503_up_to_maxretries_then_throws', async () => {
    const { fetch, count } = seqFetch([err(503), err(503), err(503), err(503)]);
    const { deps } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await expect(c.get('/v1/x')).rejects.toBeInstanceOf(InternalServerError);
    expect(count()).toBe(3); // maxRetries(2) + 1
  });

  it('test_does_not_retry_400', async () => {
    const { fetch, count } = seqFetch([err(400), ok]);
    const { deps } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await expect(c.get('/v1/x')).rejects.toMatchObject({ status: 400 });
    expect(count()).toBe(1); // no retry
  });

  it('test_honors_retry_after_header', async () => {
    const { fetch } = seqFetch([err(429, { 'retry-after': '2' }), ok]);
    const { deps, delays } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await c.get('/v1/x');
    expect(delays).toEqual([2]); // Retry-After honored exactly
  });

  it('test_non_idempotent_post_does_not_retry (EC-5)', async () => {
    const { fetch, count } = seqFetch([err(503), ok]);
    const { deps } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await expect(c.post('/v1/retrievals', { body: { query: 'q' } })).rejects.toBeInstanceOf(InternalServerError);
    expect(count()).toBe(1); // non-idempotent → 0 retries
  });

  it('test_retries_connection_error_then_succeeds', async () => {
    let i = 0;
    const fetch: FetchLike = async () => {
      if (i++ === 0) throw new TypeError('network down');
      return ok();
    };
    const { deps } = fakeDeps();
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 2 });
    await expect(c.get('/v1/x')).resolves.toEqual({ ok: true });
    expect(i).toBe(2); // connection error retried once (RagConnectionError path)
    expect(RagConnectionError).toBeDefined();
  });

  it('test_aborted_signal_short_circuits_without_sleeping', async () => {
    const { deps, delays } = fakeDeps();
    const fetch: FetchLike = async () => err(503)(); // would retry if not aborted
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch, retryDeps: deps, maxRetries: 3 });
    await expect(c.get('/v1/x', { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(RagUserAbortError);
    expect(delays).toEqual([]); // no sleep — short-circuited before any attempt
  });

  it('test_backoff_grows_exponentially_with_jitter', () => {
    const random = (): number => 1; // jitter factor 0.75
    expect(computeDelay(0, null, random, 0)).toBeCloseTo(0.5 * 0.75);
    expect(computeDelay(1, null, random, 0)).toBeCloseTo(1.0 * 0.75);
    expect(computeDelay(2, null, random, 0)).toBeCloseTo(2.0 * 0.75);
    // cap at 8s
    expect(computeDelay(10, null, random, 0)).toBeCloseTo(8 * 0.75);
  });

  it('parseRetryAfter caps at 60s and ignores malformed', () => {
    expect(parseRetryAfter('5', 0)).toBe(5);
    expect(parseRetryAfter('120', 0)).toBe(60);
    expect(parseRetryAfter('garbage', 0)).toBeNull();
    expect(parseRetryAfter('', 0)).toBeNull();
  });
});
