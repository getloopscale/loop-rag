# SEPA — Iteration 5 (resumed) / Task T2.2 / Phase PRE-RED

**MODE:** TIGHT
**Verdict:** PROCEED to RED with 3 API decisions locked

## Key findings absorbed
1. CRITICAL — Plan prose `consume(n)` contradicts ADR D5 ("`Map<key, {tokens, lastRefill}>` where key = (provider, model)") + RED test `test_multiple_keys_independent_buckets`. ADR D5 wins (canonical hierarchy). Lock API: `createTokenBucket({ratePerMinute, burst}): { consume(key: string, n: number): Promise<void> }` — factory owns internal Map.
2. MAJOR — `ratePerMinute`+`burst` are per-key ceilings (Map holds per-key state). Default OpenAI tier-1 = 500 RPM embeddings.
3. MAJOR — Sleep formula per ADR D5: `sleepMs = Math.ceil(deficit * 60_000 / ratePerMinute)`. Test uses `vi.advanceTimersByTimeAsync` (NOT sync variant) for Promise-based consume.
4. MAJOR — Top-of-file JSDoc cites ADR D5 + EC-4 + r4-api-worker-horizontal-scale backlog + "in-process only" caveat.
5. MAJOR — LRU eviction DEFERRED per Rule 11 YAGNI (realistic key cardinality ≤ 10). Add `// TODO(EC-LRU)`.

## Recommended action
Write RED tests against `consume(key, n)` signature with vi.useFakeTimers + advanceTimersByTimeAsync. Then GREEN with JSDoc covering all citations.
