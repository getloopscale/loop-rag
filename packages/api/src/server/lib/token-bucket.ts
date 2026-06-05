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

interface BucketState {
  tokens: number;
  lastRefill: number;
}

export function createTokenBucket(opts: {
  ratePerMinute: number;
  burst: number;
}): TokenBucket {
  const { ratePerMinute, burst } = opts;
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
    while (remaining > 0) {
      const b = getBucket(key);
      const taken = Math.min(b.tokens, remaining);
      b.tokens -= taken;
      remaining -= taken;
      if (remaining > 0) {
        const sleepMs = Math.ceil((remaining * 60_000) / ratePerMinute);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, sleepMs);
        });
      }
    }
  }

  return { consume };
}
