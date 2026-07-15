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
  /** ROADMAP-v7 M0 query router — true when ANY router fallback fired: the M0
   * classifier error (request proceeded on the default strategy) OR the M5 retriever
   * `graph`/`global` → vector fallback. A visible, non-silent fallback. Privacy-clean. */
  readonly query_router_fallback?: boolean | undefined;
  /** ROADMAP-v7 M5 query router — WHY the fallback fired: `classifier_error` (M0 — the
   * classifier threw), `retriever_empty` (M5 — the graph/global retrieval returned no rows),
   * or `retriever_error` (M5 — a `RetrieverError` during graph/global traversal). Absent when
   * no fallback fired. A fixed low-cardinality label, never the raw query (privacy-clean). */
  readonly query_router_fallback_reason?: string | undefined;
}

/**
 * ROADMAP-v7 M5 — dashboard router counters on the analytics summary.
 *  - `class_volume`: per-class routing volume (count of events per auto-selected class).
 *    Bounded label set (the 3 known classes); absent classes are simply omitted / 0.
 *  - `fallback_rate`: `query_router_fallback` true / total events (0..1, safe ratio).
 *  - `auto_global_success_rate`: auto-selected global events that did NOT fall back /
 *    total auto-selected global events (0..1, safe ratio; 0 when there are none).
 */
export interface RouterCounters {
  readonly class_volume: Readonly<Record<string, number>>;
  readonly fallback_rate: number;
  readonly auto_global_success_rate: number;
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
  /** ROADMAP-v7 M5 — router dashboard counters (per-class volume, fallback rate, auto-global success). */
  readonly router: RouterCounters;
}

/**
 * ROADMAP-v8 M7 — per-collection SCALE observability for the corpus-scale regime. All three signals
 * are read from persisted columns (never estimated): `extraction.tokens` = SUM(graph_extraction_cache
 * .tokens) (the real LLM extraction token cost), `communities` = count + max level + per-level from
 * graph_communities, `corpus` = document/chunk/byte totals. Zeros (never nulls) for an un-ingested
 * collection (EC-3).
 */
export interface ScaleObservability {
  readonly collection_id: string;
  /** Corpus-size signal — how much was ingested into the collection. */
  readonly corpus: { readonly documents: number; readonly chunks: number; readonly size_bytes: number };
  /** Community count/level signal — the GraphRAG community structure built over the corpus. */
  readonly communities: {
    readonly total: number;
    readonly max_level: number;
    /** Per-level community counts, e.g. `{ "0": 40, "1": 12, "2": 3 }`. Empty when none. */
    readonly per_level: Readonly<Record<string, number>>;
  };
  /** Extraction-cost signal — the LLM extraction token cost persisted in the extraction cache. */
  readonly extraction: { readonly tokens: number };
}

export interface AnalyticsSink {
  /** Persist a query event. MUST NEVER throw (fail-soft). */
  record(event: QueryEvent): Promise<void>;
  /** Live windowed aggregates for one workspace since the given instant. */
  aggregate(workspaceId: string, since: Date): Promise<AnalyticsSummary>;
  /** ROADMAP-v8 M7 — per-collection scale observability (workspace-scoped). Zeros for an un-ingested collection. */
  aggregateScale(workspaceId: string, collectionId: string): Promise<ScaleObservability>;
}

/** Empty per-collection scale observability — zeros, never nulls (EC-3). */
export function emptyScaleObservability(collectionId: string): ScaleObservability {
  return {
    collection_id: collectionId,
    corpus: { documents: 0, chunks: 0, size_bytes: 0 },
    communities: { total: 0, max_level: 0, per_level: {} },
    extraction: { tokens: 0 },
  };
}

/** Empty aggregate — zeros, never nulls (EC-3). Router counters are empty/0 (safe ratio). */
export function emptyAnalyticsSummary(since: Date): AnalyticsSummary {
  return {
    window: { since: since.toISOString() },
    totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
    latency: { p50_ms: 0, p95_ms: 0 },
    confidence: { high: 0, medium: 0, low: 0 },
    router: { class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 },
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
    aggregateScale(_workspaceId: string, collectionId: string): Promise<ScaleObservability> {
      return Promise.resolve(emptyScaleObservability(collectionId));
    },
  };
}
