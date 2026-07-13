/**
 * POST /v1/retrievals — vector retrieval MVP (R4.1.4).
 *
 * Plan: knowledge-base/plans/r4-api-retrievals-plan.md v1.0
 * Blueprint D1-D7 + EC-1..EC-5 absorbed.
 * /review 2026-06-07 absorption (NEEDS_FIXES → READY_TO_MERGE iteration):
 *   - F-api-2/3: reuse lib `MetadataFilterSchema` + `RetrievalStrategySchema`
 *     instead of opaque `z.record` — closes the "parallel schema" gap and
 *     fixes filter value-shape validation (`$gt: "string"` now rejected
 *     at Zod parse time by lib's `ValueOperatorObjectSchema.strict()`).
 *   - F-api-4: distinguish RetrieverError variants — infra-fault (dim
 *     mismatch, ScoredChunk parse drift) → 503 + Retry-After; client-fault
 *     (filter shape, depth) → 422. Caller can retry transient infra fault.
 *   - F-xval-3: catch `EmbedderError` at handler boundary → 503
 *     `embedder_unavailable` + Retry-After header (EC-3 absorption now
 *     code-visible, not just plan-prose).
 *   - F-api-6: drop `status as 400` cast — `jsonErr` is typed via Hono's
 *     `StatusCode` union directly.
 *   - Response shape: `{trace_id, results}` per lib `RetrievalResponseSchema`.
 *
 * Body shape (D1 — flat, NOT nested search_settings):
 *   { query, strategy: 'vector'|'keyword'|'hybrid', top_k?, filter?, collection_id }
 *
 * Strategy dispatch (r4-api-hybrid-retrieval): the injected `retriever` is the
 * strategy-dispatching retriever (providers/retriever-selection.ts) — it routes
 * to the lib vector/keyword/hybrid retriever by `req.strategy`. No 501 gate.
 *
 * Status codes:
 *   200 — success → { trace_id, results: ScoredChunk[] }
 *   400 — empty/whitespace query | invalid_json
 *   404 — collection_not_found
 *   422 — invalid_collection_id | invalid_request (incl. unknown filter operator)
 *   503 — embedder_unavailable | retrieval_infra_error (with Retry-After)
 *
 * Reuses R1.4 Retriever interface (text-shaped retrieve) — embedder is
 * constructed inside the retriever via createVectorRetriever DI. NO SQL
 * reimpl (D4); NO duplicate embedder call in handler.
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import { createId } from '@paralleldrive/cuid2';
import { type Cache, retrievalCacheKey } from '@usetheo/rag/caches';
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';
import {
  MetadataFilterSchema,
  RetrievalStrategySchema,
} from '@usetheo/rag/contract/retrieval';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';
import type { Reranker } from '@usetheo/rag/rerankers';
import { z } from 'zod';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { buildRouterTrace, routeStrategy } from '../providers/query-router.js';
import type {
  DispatchingRetriever,
  RetrieverFallbackObserver,
} from '../providers/retriever-selection.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { Logger } from '../shared/logger.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';
import type { CollectionsRepository } from '../store/collections-store.js';

import { mapDomainErrorToResponse } from './_internal/helpers.js';


/**
 * HTTP request schema = slice-specific wrapper REUSING lib building blocks:
 *   - `MetadataFilterSchema` validates filter shape, depth (≤ 8), and
 *     value types per operator (closes F-api-3).
 *   - `RetrievalStrategySchema` enforces the strategy enum.
 *   - HTTP-specific tightenings: `top_k` ≤ 50 per ADR D2 (lib allows 100);
 *     `collection_id` REQUIRED with .min(1) per EC-4 (lib's `collection`
 *     is optional); `query.max(8192)` mirrors lib's bound, closing the
 *     uncapped-query DoS gap flagged in F-api-2.
 */
export const RetrievalRequestSchema = z
  .object({
    query: z.string().max(8192),
    strategy: RetrievalStrategySchema.default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    filter: MetadataFilterSchema.optional(),
    collection_id: z.string().min(1),
    // r4-api-reranking: opt-in cross-encoder reranking (R2.2). Default false →
    // existing callers unchanged. When true, the handler applies the injected
    // reranker AFTER retrieve (the retriever itself stays rerank:false).
    rerank: z.boolean().default(false),
    rerank_top_n: z.number().int().min(1).max(50).optional(),
    // M10 (T1.3/T2.3): activated retrieval knobs. `recency_bias` biases scores
    // toward recently-ingested chunks; `max_chunks_per_document` caps per-doc
    // contribution. HTTP bounds mirror the library (recency default false → old
    // callers unchanged; cap 1..50 like top_k).
    recency_bias: z.boolean().default(false),
    max_chunks_per_document: z.number().int().min(1).max(50).optional(),
  })
  .strict();

type RetrievalRequest = z.infer<typeof RetrievalRequestSchema>;

export interface RetrievalsRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  /**
   * The strategy-dispatching retriever. Typed as `DispatchingRetriever` (ROADMAP-v7 M5)
   * so the handler can pass the per-request fallback observer as the 2nd `retrieve`
   * arg. A plain `Retriever` test seam is still assignable (the observer param is
   * optional), so existing single-retriever overrides keep working unchanged.
   */
  readonly retriever: DispatchingRetriever;
  /** r4-api-reranking: post-retrieve reranker (R2.2). When absent, rerank is skipped. */
  readonly reranker?: Reranker;
  /** M5 rag-analytics: fail-soft event sink. When absent, no analytics recorded. */
  readonly analyticsSink?: AnalyticsSink;
  /** M9 caching layer: exact retrieval cache. When absent OR a no-op cache,
   * every request runs the retriever (today's behavior). */
  readonly cache?: Cache;
  /** ROADMAP-v7 M0 query router: when present (THEORAG_QUERY_ROUTER on), a request
   * that OMITS `strategy` has its strategy auto-selected from the query class
   * (global_sensemaking → 'global'). Absent → the router is a no-op (byte-identical). */
  readonly queryClassifier?: QueryClassifier;
  /** r4-api-observability / ROADMAP-v7 M5: structured logger for the retriever-fallback
   * log line. Absent → the fallback is metered on the analytics event only (no log). */
  readonly logger?: Logger;
}

/** Retrieval-cache TTL (ms). Invalidated structurally by the collection epoch. */
const RETRIEVAL_CACHE_TTL_MS = 3_600_000; // 1h

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route def.
// Exported + registered UNCONDITIONALLY in app.ts so the public spec documents
// /v1/retrievals even when the embedder/retriever is not configured at runtime
// (the live handler below is mounted conditionally; the contract is not).
const orErr = oz.object({ error: oz.string() }).passthrough();
export const retrievalsRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/retrievals', security: [{ bearerAuth: [] }], tags: ['retrievals'],
    request: { body: { content: { 'application/json': { schema: oz.object({ query: oz.string(), strategy: oz.enum(['vector', 'keyword', 'hybrid', 'graph', 'global']).optional(), top_k: oz.number().optional(), filter: oz.record(oz.unknown()).optional().openapi({ description: 'Mongo-style metadata filter (max depth 8). Value operators: $eq $ne $gt $gte $lt $lte $in $nin. Logical operators: $and / $or (array of filters) and $not (GROUP-level wrapper `{"$not": {<filter>}}` — a deliberate divergence from MongoDB field-level `$not`; field-level `{field: {"$not": ...}}` is unsupported). Negation ($ne/$nin/single-field $not) is NULL-safe: a document missing the key matches. An unknown operator returns 422 invalid_request.' }), collection_id: oz.string(), rerank: oz.boolean().optional(), rerank_top_n: oz.number().optional(), recency_bias: oz.boolean().optional().openapi({ description: 'M10: bias scores toward recently-ingested chunks (additive time-decay on chunks.created_at). Default false.' }), max_chunks_per_document: oz.number().optional().openapi({ description: 'M10: cap how many chunks any single document contributes to the result set (1..50).' }) }) } } } },
    responses: {
      200: { description: 'Retrieval results. NOTE: `results[].score` semantics depend on `strategy` — `vector` returns cosine similarity (~0.7–1.0), `keyword` returns Postgres `ts_rank`, `hybrid` returns Reciprocal Rank Fusion scores (small positive fractions ~1/60). Do NOT compare scores across strategies. When `rerank=true`, the array order is authoritative (sorted by `rerank_score` from the configured reranker); the `score` field remains the pre-rerank retrieval score. NOTE: the deployment-default reranker is a passthrough stub (identity order, `rerank_score = score`); a real cross-encoder reorders only when the server is started with `THEORAG_RERANKER=local`.', content: { 'application/json': { schema: oz.object({ trace_id: oz.string(), results: oz.array(oz.object({}).passthrough()), router: oz.object({ class: oz.string().optional(), strategy: oz.string(), fell_back: oz.boolean(), reason: oz.string().optional() }).optional().openapi({ description: 'ROADMAP-v7 M5 router-decision trace — present ONLY when the query router ran (THEORAG_QUERY_ROUTER on AND the caller omitted `strategy`). `class` is the auto-selected query class; `strategy` the effective strategy; `fell_back` true when a fallback fired; `reason` (classifier_error | retriever_empty | retriever_error) when it did. Privacy-clean: never the raw query. Absent when the router is off or the caller passed an explicit strategy.' }) }) } } },
      400: { description: 'Empty query / invalid JSON', content: { 'application/json': { schema: orErr } } },
      404: { description: 'Collection not found', content: { 'application/json': { schema: orErr } } },
      422: { description: 'Validation error (`invalid_request`) — malformed body, out-of-range top_k, filter depth > 8, or an unknown/unsupported filter operator (e.g. `$regex`, or a field-level `$not`).', content: { 'application/json': { schema: orErr } } },
      503: { description: 'Embedder / retrieval infra unavailable', content: { 'application/json': { schema: orErr } } },
    },
  }),
];

export function registerRetrievalsRoutes(
  app: OpenAPIHono,
  deps: RetrievalsRoutesDeps,
): void {
  const { retriever } = deps;

  // OpenAPI registration happens unconditionally in app.ts (see retrievalsRouteDefs
  // export) — here we only mount the live handler.
  app.post('/v1/retrievals', requireScopeOnPrincipal('rag:read'), async (c) => {
    const startedAt = Date.now(); // M5: in-handler latency (boundary OTel is HTTP-level)
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonErr(c, 400, { error: 'invalid_json' });
    }

    const parsed = RetrievalRequestSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const path = firstIssue?.path.join('.') ?? '';
      // EC-4 absorbed: empty/missing collection_id → 422 invalid_collection_id
      if (path === 'collection_id') {
        return jsonErr(c, 422, { error: 'invalid_collection_id' });
      }
      return jsonErr(c, 422, {
        error: 'invalid_request',
        detail: firstIssue?.message ?? 'validation failed',
        path,
      });
    }
    const req: RetrievalRequest = parsed.data;

    // EC-2 absorbed: whitespace-only query → 400 empty_query
    if (req.query.trim().length === 0) {
      return jsonErr(c, 400, { error: 'empty_query' });
    }

    // ROADMAP-v7 M0 — query router: when enabled AND the caller OMITTED `strategy`, classify the
    // query and auto-select one (global_sensemaking → 'global'; else keep the default). Explicit
    // strategy always wins; a classifier error fails soft (ADR-M0-2/M0-3). Computed before the cache
    // key so the effective strategy discriminates the cache + drives the retriever.
    const callerOmittedStrategy = (body as { strategy?: unknown }).strategy === undefined;
    const routerDecision = await routeStrategy(deps.queryClassifier, callerOmittedStrategy, req.query);
    const effectiveStrategy = routerDecision.strategy ?? req.strategy;

    // M4: operator validation is the schema's job — `MetadataFilterSchema`
    // (the lib contract, reused at parse above) accepts exactly the operators
    // the composer supports and rejects unknown ops via `.strict()` +
    // `validateKeys` → 422 `invalid_request`. No separate allow-list: a single
    // shared gate is the structural guarantee that HTTP == lib (no drift).

    // 404 collection_id existence check (scoped to the caller's workspace)
    const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, {
        error: 'collection_not_found',
        id: req.collection_id,
      });
    }

    try {
      // M9 exact retrieval cache: key includes the collection epoch (D2). The
      // trace_id is per-request, so we cache only the `ScoredChunk[]` results
      // and mint a fresh trace_id on a hit. Fail-open throughout.
      const ck =
        deps.cache !== undefined
          ? retrievalCacheKey({
              workspaceId: getPrincipal(c).workspaceId,
              collectionId: req.collection_id,
              epoch: collection.cache_epoch,
              query: req.query,
              top_k: req.top_k,
              strategy: effectiveStrategy,
              rerank: req.rerank,
              ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
              recency_bias: req.recency_bias,
              ...(req.max_chunks_per_document !== undefined
                ? { max_chunks_per_document: req.max_chunks_per_document }
                : {}),
              ...(req.filter !== undefined ? { filter: req.filter } : {}),
            })
          : undefined;

      if (deps.cache !== undefined && ck !== undefined) {
        const cached = await deps.cache.get<ScoredChunk[]>(ck.ns, ck.key).catch(() => undefined);
        // EC-2: re-validate the shape; a non-array is treated as a MISS.
        if (Array.isArray(cached)) {
          const hitLatency = Date.now() - startedAt;
          void recordAnalyticsSafe(deps.analyticsSink, {
            workspace_id: getPrincipal(c).workspaceId,
            collection_id: req.collection_id,
            operation: 'retrieval',
            strategy: effectiveStrategy,
            top_k: req.top_k,
            rerank: req.rerank,
            recency_bias: req.recency_bias,
            ...(req.max_chunks_per_document !== undefined ? { max_chunks_per_document: req.max_chunks_per_document } : {}),
            result_count: cached.length,
            empty_retrieval: cached.length === 0,
            latency_ms: hitLatency,
            cache_hit: true,
            // v7 M0/M5 — the router decision, when it ran (a cache hit skips retrieval, so
            // no retriever fallback here; only the class + a classifier-error fallback apply).
            ...(routerDecision.routerClass !== undefined ? { query_router_class: routerDecision.routerClass } : {}),
            ...(routerDecision.fallback === true
              ? { query_router_fallback: true, query_router_fallback_reason: 'classifier_error' }
              : {}),
          });
          // v7 M5 — the decision trace on a cache hit (no retriever fallback → undefined recorder).
          const cachedRouter = buildRouterTrace(routerDecision, effectiveStrategy, undefined);
          return c.json({
            trace_id: `trc_${createId()}`,
            results: cached,
            ...(cachedRouter !== undefined ? { router: cachedRouter } : {}),
          });
        }
      }

      // ROADMAP-v7 M5 — per-request retriever-fallback recorder. Set EXACTLY once by the
      // dispatcher's observer when a `graph`/`global` retrieval falls back to vector
      // (`retriever_empty` / `retriever_error`). Request-scoped (never shared) — no concurrency
      // hazard. Populates the metered `query_router_fallback` + reason + the response trace.
      // The params are typed to the core observer contract (`string`); the dispatcher only ever
      // supplies `from ∈ {'graph','global'}` + a `RetrieverFallbackReason`.
      let retrieverFallback: { from: string; reason: string } | undefined;
      const onRetrieverFallback: RetrieverFallbackObserver = (from, reason): void => {
        retrieverFallback = { from, reason };
        // Structured, privacy-clean log (NO query text) so ops see the previously-silent fallback.
        deps.logger?.info({ from, reason }, 'retriever_fallback');
      };

      // The retriever stays rerank:false (vector/keyword/hybrid reject rerank:true
      // — retriever-level rerank is deferred); reranking is a post-retrieve step.
      let scored = await retriever.retrieve(
        {
          query: req.query,
          top_k: req.top_k,
          strategy: effectiveStrategy,
          rerank: false,
          // M10 (T2.3/T1.2): activated knobs threaded from the request.
          recency_bias: req.recency_bias,
          ...(req.max_chunks_per_document !== undefined
            ? { max_chunks_per_document: req.max_chunks_per_document }
            : {}),
          collection: req.collection_id,
          // issue #61 — 2nd-layer tenant isolation from the resolved Principal (never the body).
          workspaceId: getPrincipal(c).workspaceId,
          ...(req.filter !== undefined ? { filter: req.filter } : {}),
        },
        onRetrieverFallback,
      );
      // r4-api-reranking (ADR D3): re-score + reorder the candidates with the
      // injected cross-encoder when rerank=true. Composes with any strategy.
      if (req.rerank && deps.reranker !== undefined) {
        scored = await deps.reranker.rerank(req.query, scored, {
          ...(req.rerank_top_n !== undefined ? { top_n: req.rerank_top_n } : {}),
        });
      }
      // Store on miss (fail-open).
      if (deps.cache !== undefined && ck !== undefined) {
        void deps.cache.set(ck.ns, ck.key, scored, RETRIEVAL_CACHE_TTL_MS).catch(() => undefined);
      }
      // M5 rag-analytics: fire-and-forget, fail-soft, privacy-clean event (NO
      // query text). `void` keeps the analytics INSERT OFF the response hot path
      // (latency); `recordAnalyticsSafe` swallows all errors so there is no
      // unhandled rejection. The recording sink pushes synchronously, so tests
      // observe the event deterministically (ADR D2 refined).
      void recordAnalyticsSafe(deps.analyticsSink, {
        workspace_id: getPrincipal(c).workspaceId,
        collection_id: req.collection_id,
        operation: 'retrieval',
        strategy: effectiveStrategy,
        top_k: req.top_k,
        rerank: req.rerank,
        recency_bias: req.recency_bias,
        ...(req.max_chunks_per_document !== undefined ? { max_chunks_per_document: req.max_chunks_per_document } : {}),
        result_count: scored.length,
        empty_retrieval: scored.length === 0,
        latency_ms: Date.now() - startedAt,
        cache_hit: false,
        // v7 M0 — the router decision, when it ran (absent when off or the caller was explicit).
        ...(routerDecision.routerClass !== undefined ? { query_router_class: routerDecision.routerClass } : {}),
        // v7 M0/M5 — the fallback is VISIBLE + carries a reason. Priority: a RETRIEVER
        // fallback (M5 — the graph/global→vector path fired) reports its reason; else the
        // M0 classifier-error fallback reports `classifier_error`. Either fires exactly one flag.
        ...(retrieverFallback !== undefined
          ? { query_router_fallback: true, query_router_fallback_reason: retrieverFallback.reason }
          : routerDecision.fallback === true
            ? { query_router_fallback: true, query_router_fallback_reason: 'classifier_error' }
            : {}),
      });
      // v7 M5 — the privacy-clean router-decision trace, present ONLY when the router ran
      // (off / explicit strategy → undefined → omitted → byte-identical, ADR-M5-5).
      const router = buildRouterTrace(routerDecision, effectiveStrategy, retrieverFallback);
      return c.json({
        trace_id: `trc_${createId()}`,
        results: scored,
        ...(router !== undefined ? { router } : {}),
      });
    } catch (err) {
      const mapped = mapDomainErrorToResponse(c, err);
      if (mapped !== undefined) return mapped;
      throw err;
    }
  });
}
