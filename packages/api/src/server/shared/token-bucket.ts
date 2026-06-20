/**
 * In-process token-bucket backpressure helper per ADR D5 (token-bucket
 * backpressure layered over pg-boss group tiers).
 *
 * Per-key state lives in an internal `Map<key, {tokens, lastRefill}>` where
 * `key` is the caller-chosen (provider, model) tuple (e.g.,
 * `"openai:text-embedding-3-small"`). All keys share the SAME `ratePerMinute`
 * + `burst` ceilings configured at factory time — OpenAI tier-1 default is
 * 500 RPM embeddings per ADR D5.
 *
 * Sleep formula (consume waits this long when bucket has deficit):
 *   sleepMs = Math.ceil(remaining * 60_000 / ratePerMinute)
 * Continuous refill happens lazily at every consume() call based on elapsed
 * time since `lastRefill`, capped at `burst`.
 *
 * EC-4 absorbed — SINGLE-WORKER MVP CAP: this bucket is in-process. Running
 * multiple worker replicas would give each its own independent bucket and
 * collectively exceed the OpenAI ceiling -> 429 storms. MVP enforces
 * `replicas: 1` in `docker-compose.yaml` (T5.3) + Accepted Risk #6. Multi-
 * worker horizontal scale requires a Postgres-backed bucket (SELECT FOR
 * UPDATE on `rate_buckets` table) and is backlogged as the
 * `r4-api-worker-horizontal-scale` slice.
 *
 * @see ADR D5 (.claude/knowledge-base/plans/r4-api-documents-plan.md § D5)
 * @see EC-4 (single-worker MVP cap absorbed)
 * @see backlog slice `r4-api-worker-horizontal-scale` (Postgres-backed bucket)
 */
export interface TokenBucket {
  consume(key: string, n: number): Promise<void>;
}

export class TokenBucketTimeoutError extends Error {
  constructor(
    public readonly key: string,
    public readonly requested: number,
    public readonly waitedMs: number,
  ) {
    super(
      `TokenBucketTimeoutError: key="${key}" requested=${requested} waited ${waitedMs}ms (exceeds maxWaitMs cap)`,
    );
    Object.setPrototypeOf(this, TokenBucketTimeoutError.prototype);
    this.name = 'TokenBucketTimeoutError';
  }
}

interface BucketState {
  tokens: number;
  lastRefill: number;
}

export function createTokenBucket(opts: {
  ratePerMinute: number;
  burst: number;
  /**
   * F-pipe-9 fix: hard cap on the cumulative wait inside `consume()`.
   * Without this, a `consume(key, n >> burst)` with small `ratePerMinute`
   * could sleep ~100 minutes — pg-boss default 30min job timeout would
   * then kill the job opaquely. Default: 5 minutes (300_000 ms).
   * Set to Infinity to opt out.
   */
  maxWaitMs?: number;
}): TokenBucket {
  const { ratePerMinute, burst } = opts;
  const maxWaitMs = opts.maxWaitMs ?? 300_000;
  // TODO(EC-LRU): bound Map size. YAGNI for current key cardinality (<= 10 distinct
  // (provider, model) tuples per worker process). Promote to LRU when key
  // cardinality grows.
  const buckets = new Map<string, BucketState>();

  function getBucket(key: string): BucketState {
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing) {
      const fresh: BucketState = { tokens: burst, lastRefill: now };
      buckets.set(key, fresh);
      return fresh;
    }
    const refilled = ((now - existing.lastRefill) * ratePerMinute) / 60_000;
    existing.tokens = Math.min(burst, existing.tokens + refilled);
    existing.lastRefill = now;
    return existing;
  }

  async function consume(key: string, n: number): Promise<void> {
    let remaining = n;
    let waitedMs = 0;
    while (remaining > 0) {
      const b = getBucket(key);
      const taken = Math.min(b.tokens, remaining);
      b.tokens -= taken;
      remaining -= taken;
      if (remaining > 0) {
        const sleepMs = Math.ceil((remaining * 60_000) / ratePerMinute);
        // F-pipe-9 fix: bound cumulative wait by maxWaitMs
        if (waitedMs + sleepMs > maxWaitMs) {
          throw new TokenBucketTimeoutError(key, n, waitedMs);
        }
        waitedMs += sleepMs;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, sleepMs);
        });
      }
    }
  }

  return { consume };
}
