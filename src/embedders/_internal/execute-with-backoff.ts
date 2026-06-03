/**
 * Exponential backoff with jitter — pure stdlib, no external retry lib.
 *
 * Adapted from r2r's `EmbeddingProvider._execute_with_backoff_async/sync`
 * base class (Blueprint Q4 evidence: `r2r/py/core/providers/embeddings/`).
 * r2r uses `asyncio.sleep + random.uniform`; TS stdlib equivalent is
 * `setTimeout + Math.random`.
 *
 * Per plan r1-3-embedders v1.1 ADR D4: defaults match r2r
 * `{ maxRetries=3, initialBackoff=1000ms, maxBackoff=64000ms }`.
 *
 * EC-4 absorption: caller-cancelled requests throw an `Error` whose
 * `name === 'AbortError'` (openai-node honors AbortSignal this way; the
 * Web Fetch API does too). When detected, propagate WITHOUT retry.
 */

import { EmbedderError } from '../types.js';

export interface ExecuteWithBackoffOptions {
  /** Maximum attempts (inclusive of first try). Default 3. */
  maxRetries?: number;
  /** First sleep upper bound in ms. Default 1000. */
  initialBackoff?: number;
  /** Cap on the doubling backoff in ms. Default 64000. */
  maxBackoff?: number;
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_INITIAL_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 64000;

export async function executeWithBackoff<T>(
  fn: () => Promise<T>,
  opts: ExecuteWithBackoffOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const initialBackoff = opts.initialBackoff ?? DEFAULT_INITIAL_BACKOFF_MS;
  const maxBackoff = opts.maxBackoff ?? DEFAULT_MAX_BACKOFF_MS;

  if (!Number.isInteger(maxRetries) || maxRetries < 1) {
    throw new EmbedderError(
      'maxRetries must be a positive integer',
      null,
      { maxRetries },
    );
  }

  let backoff = initialBackoff;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      // EC-4 absorbed: caller-cancelled (AbortError) propagates WITHOUT retry.
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      if (attempt === maxRetries - 1) {
        throw err;
      }
      // Jitter: sleep for a uniform random value in [0, backoff).
      const sleepFor = Math.random() * backoff;
      await new Promise<void>((resolve) => setTimeout(resolve, sleepFor));
      backoff = Math.min(backoff * 2, maxBackoff);
    }
  }

  // Unreachable in practice — the loop body always returns or throws on each
  // attempt for `maxRetries >= 1` (which is enforced above). Defensive throw
  // to satisfy the type system without fabricating a cause chain.
  throw new EmbedderError('executeWithBackoff: unreachable');
}
