/**
 * Retry policy for `@usetheo/rag-sdk` (plan r4-sdk-typescript T1.4, ADR D4).
 *
 * Retries 429/5xx/connection errors with exponential backoff + jitter, honoring
 * `Retry-After`. `sleep` and `random` are injectable so tests are deterministic
 * (no real timers). Unbreakable Rule 8 — retry with a ceiling, never infinite.
 */
import { RagAPIError, RagConnectionError, RagUserAbortError } from './errors.js';

/** Default maximum number of RETRIES (total attempts = maxRetries + 1). */
export const DEFAULT_MAX_RETRIES = 2;
const BASE_DELAY_SECONDS = 0.5;
const MAX_BACKOFF_SECONDS = 8;
const MAX_RETRY_AFTER_SECONDS = 60;

/** Injectable side effects for deterministic testing. */
export interface RetryDeps {
  /** Resolves after `seconds`. Default sleeps real time. */
  readonly sleep: (seconds: number) => Promise<void>;
  /** Returns [0,1). Default `Math.random`. */
  readonly random: () => number;
}

export const realRetryDeps: RetryDeps = {
  sleep: (seconds) => new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000)),
  random: () => Math.random(),
};

/** True when `error` is a retryable failure (connection, 429, or 5xx). */
export function shouldRetry(error: unknown, attempt: number, maxRetries: number): boolean {
  if (attempt >= maxRetries) return false;
  if (error instanceof RagConnectionError) return true;
  if (error instanceof RagAPIError) {
    return error.status === 429 || error.status >= 500;
  }
  return false;
}

/** Parse a `Retry-After` header value (seconds or HTTP-date) into seconds, capped. */
export function parseRetryAfter(headerValue: string | null | undefined, nowMs: number): number | null {
  if (headerValue == null || headerValue.trim() === '') return null;
  const asNumber = Number(headerValue);
  if (Number.isFinite(asNumber)) {
    if (asNumber < 0) return null;
    return Math.min(asNumber, MAX_RETRY_AFTER_SECONDS);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isNaN(dateMs)) return null;
  const deltaSeconds = (dateMs - nowMs) / 1000;
  if (deltaSeconds <= 0) return 0;
  return Math.min(deltaSeconds, MAX_RETRY_AFTER_SECONDS);
}

/**
 * Delay (seconds) before the next attempt. Honors `Retry-After` when present;
 * otherwise exponential backoff `min(0.5·2^attempt, 8)` with up to 25% downward
 * jitter.
 */
export function computeDelay(
  attempt: number,
  retryAfterHeader: string | null | undefined,
  random: () => number,
  nowMs: number,
): number {
  const retryAfter = parseRetryAfter(retryAfterHeader, nowMs);
  if (retryAfter != null) return retryAfter;
  const exp = Math.min(BASE_DELAY_SECONDS * 2 ** attempt, MAX_BACKOFF_SECONDS);
  const jitter = 1 - random() * 0.25;
  return exp * jitter;
}

/**
 * Run `fn`, retrying on retryable failures up to `maxRetries`. An already-aborted
 * `signal` short-circuits to `RagUserAbortError` without sleeping.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: {
    maxRetries: number;
    deps: RetryDeps;
    signal?: AbortSignal | undefined;
    now?: () => number;
  },
): Promise<T> {
  const { maxRetries, deps, signal } = opts;
  const now = opts.now ?? ((): number => 0);
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new RagUserAbortError();
    try {
      return await fn();
    } catch (error) {
      if (!shouldRetry(error, attempt, maxRetries)) throw error;
      if (signal?.aborted) throw new RagUserAbortError();
      const retryAfter = error instanceof RagAPIError ? error.headers?.get('retry-after') : null;
      await deps.sleep(computeDelay(attempt, retryAfter, deps.random, now()));
    }
  }
}
