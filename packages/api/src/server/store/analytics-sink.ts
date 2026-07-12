/**
 * AnalyticsSink — M5 privacy-first RAG query analytics port (DIP).
 *
 * `record(event)` persists ONE aggregate, PII-free `QueryEvent` and NEVER throws
 * (fail-soft — blueprint rag-analytics ADR D2, mirroring anythingllm
 * `eventLogs.js:4-23`): an analytics write failure must never break a retrieval
 * or answer response. `aggregate()` computes live windowed aggregates for
 * `GET /v1/analytics` (no rollup table — ADR D3).
 *
 * Privacy invariant: `QueryEvent` has NO field that can hold the user's query
 * text or the generated answer — only typed, aggregate-able fields. This is the
 * compile-time half of the no-raw-text guarantee (the DB table is the other half).
 */

/** One privacy-clean analytics event. NO raw query text — by shape. */
export interface QueryEvent {
  readonly workspace_id: string;
  readonly collection_id?: string | undefined;
  readonly operation: 'retrieval' | 'answer';
  readonly strategy?: string | undefined;
  readonly top_k?: number | undefined;
  readonly rerank?: boolean | undefined;
  /** M10 — recency bias flag recorded per query event (privacy-clean boolean). */
  readonly recency_bias?: boolean | undefined;
  /** M10 — per-document cap value recorded per query event (low cardinality). */
  readonly max_chunks_per_document?: number | undefined;
  readonly self_check?: boolean | undefined;
  readonly corrective?: boolean | undefined;
  /** M3 crag-web-fallback — true when the corpus-miss branch actually returned
   * web results for this answer (the branch fired AND the web helped). The
   * wiring-triad runtime metric: lets ops see how often the corpus genuinely
   * misses AND the web fallback saves it. Privacy-clean (boolean). */
  readonly web_fallback_used?: boolean | undefined;
  readonly result_count: number;
  readonly empty_retrieval: boolean;
  readonly latency_ms: number;
  readonly confidence?: 'high' | 'medium' | 'low' | undefined;
  readonly prompt_tokens?: number | undefined;
  readonly completion_tokens?: number | undefined;
  readonly total_tokens?: number | undefined;
  /** M9 caching layer — true when this response was served from the answer/
   * retrieval cache (a cache hit). Privacy-clean (boolean). */
  readonly cache_hit?: boolean | undefined;
  /** M9 — estimated latency saved by a cache hit (ms): the stored live-path
   * baseline minus the hit latency, clamped to ≥ 0 (EC-4). Absent on a miss. */
  readonly saved_latency_ms?: number | undefined;
  /** ROADMAP-v7 M0 query router — the class the router assigned when it
   * auto-selected the strategy (`local_fact` | `global_sensemaking` | `multi_hop`).
   * Absent when the router is off OR the caller passed an explicit strategy.
   * Privacy-clean (a fixed low-cardinality label, never the raw query). */
  readonly query_router_class?: string | undefined;
  /** ROADMAP-v7 M0 query router — true when the classifier errored and the request
   * proceeded on the default strategy (a visible, non-silent fallback). Privacy-clean. */
  readonly query_router_fallback?: boolean | undefined;
}

/** Live aggregate summary returned by `GET /v1/analytics`. */
export interface AnalyticsSummary {
  readonly window: { readonly since: string };
  readonly totals: {
    readonly retrievals: number;
    readonly answers: number;
    readonly empty_retrieval_rate: number;
  };
  readonly latency: { readonly p50_ms: number; readonly p95_ms: number };
  readonly confidence: { readonly high: number; readonly medium: number; readonly low: number };
}

export interface AnalyticsSink {
  /** Persist a query event. MUST NEVER throw (fail-soft). */
  record(event: QueryEvent): Promise<void>;
  /** Live windowed aggregates for one workspace since the given instant. */
  aggregate(workspaceId: string, since: Date): Promise<AnalyticsSummary>;
}

/** Empty aggregate — zeros, never nulls (EC-3). */
export function emptyAnalyticsSummary(since: Date): AnalyticsSummary {
  return {
    window: { since: since.toISOString() },
    totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
    latency: { p50_ms: 0, p95_ms: 0 },
    confidence: { high: 0, medium: 0, low: 0 },
  };
}

/**
 * Belt-and-suspenders fail-soft emit. A compliant `AnalyticsSink.record` already
 * never throws (ADR D2), but a buggy/non-compliant impl MUST still never break
 * the retrieval/answer response — so call sites use this wrapper. No-op when the
 * sink is absent.
 */
export async function recordAnalyticsSafe(
  sink: AnalyticsSink | undefined,
  event: QueryEvent,
): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.record(event);
  } catch {
    /* fail-soft: analytics never breaks the request */
  }
}

/**
 * No-op sink — used when analytics is disabled (`LOOPKNOWLEDGE_ANALYTICS=off`) or no
 * Postgres pool is present. `record` is a no-op; `aggregate` returns zeros.
 */
export function createNoopAnalyticsSink(): AnalyticsSink {
  return {
    record(): Promise<void> {
      return Promise.resolve();
    },
    aggregate(_workspaceId: string, since: Date): Promise<AnalyticsSummary> {
      return Promise.resolve(emptyAnalyticsSummary(since));
    },
  };
}
