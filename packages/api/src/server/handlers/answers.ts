/**
 * POST /v1/answers — full-RAG MVP (R4.1.5 T3.1).
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2
 * (SHA 5eb54183b03328adfff0c43596c8460796f36d516fe8afbb12b6146aebd0226c)
 *
 * Mirrors rc.13 retrievals.ts shape end-to-end with the LLM-specific
 * additions:
 *   - D1: single Zod object body (NOT R2R multi-Body)
 *   - D2: delegates to `pipeline.answer` — ZERO RAG orchestration in api
 *         (Unbreakable Rule 9)
 *   - D3: error classification — LlmProviderError → 503 + Retry-After;
 *         EmbedderError → 503 + Retry-After; RetrieverError classifier
 *         (rc.13 reuse: infra → 503, client → 422); PipelineError → 422
 *   - D4: returns lib's Answer as-is (already AnswerSchema.parse()-validated
 *         by lib's `answerImpl` final line) — no parallel typing
 *
 * Body shape (D1):
 *   { question, collection_id, top_k? }
 *
 * Status codes:
 *   200 — success → Answer (validated by lib AnswerSchema)
 *   400 — empty_question | invalid_json
 *   404 — collection_not_found
 *   422 — invalid_collection_id | invalid_request | retrieval_failed | answer_failed
 *   503 — llm_unavailable | embedder_unavailable | retrieval_infra_error
 *         (all with Retry-After: 5)
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import {
  type Cache,
  answerCacheKey,
  semanticLookup,
  semanticNamespace,
  semanticStore,
} from 'looprag/caches';
import { makeId } from 'looprag/contract/_shared';
import { type Answer, AnswerSchema } from 'looprag/contract/answer';
import { RetrievalStrategySchema } from 'looprag/contract/retrieval';
import type { Embedder } from 'looprag/embedders';
import type { Pipeline } from 'looprag/pipeline';
import type { QueryClassifier } from 'looprag/query-classifier';
import { z } from 'zod';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { buildRouterTrace, routeStrategy } from '../providers/query-router.js';
import type { RetrieverFallbackObserver } from '../providers/retriever-selection.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { Logger } from '../shared/logger.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';
import type { CollectionsRepository } from '../store/collections-store.js';

import { mapDomainErrorToResponse } from './_internal/helpers.js';


/** M3 crag-web-fallback runtime metric: true when the answer was grounded on
 * web-sourced chunks (the corpus-miss branch fired AND the web helped). Derived
 * from the chunk metadata (`source === 'web'`, stamped by the Tavily adapter) so
 * no pipeline signature change is needed. Shared by answers.ts + answers-stream.ts. */
export function usedWebFallback(answer: Answer): boolean {
  return answer.retrieved_chunks?.some((ch) => ch.metadata?.['source'] === 'web') ?? false;
}

// Exported for reuse by the streaming sibling handler (answers-stream.ts) so
// both endpoints validate request bodies identically (DRY).
export const AnswerRequestSchema = z
  .object({
    question: z.string().max(8192),
    collection_id: z.string().min(1),
    // M23: retriever selection on the ask path, identical enum to /v1/retrievals.
    // Default 'vector' → existing callers unchanged; graph + global fail-close to vector
    // via the injected dispatcher (createDispatchingRetriever + graphWithVectorFallback).
    strategy: RetrievalStrategySchema.default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    // r4-api-reranking: opt-in cross-encoder reranking (R2.2). Default false →
    // existing callers unchanged. When true, pipeline.answer/answerStream rerank
    // post-retrieval (queryImpl) via the injected reranker.
    rerank: z.boolean().default(false),
    rerank_top_n: z.number().int().min(1).max(50).optional(),
    // M0 self-rag-self-check: opt-in groundedness self-check. Default false →
    // existing callers unchanged. When true, the answer is graded for
    // groundedness and `confidence` is populated (regenerated once if ungrounded).
    self_check: z.boolean().default(false),
    // M1 crag-corrective: opt-in corrective retrieval. Default false. When true,
    // an irrelevant retrieval triggers one query-rewrite + re-retrieve before
    // generation.
    corrective: z.boolean().default(false),
    // M3 crag-web-fallback: opt-in web-search fallback on a genuine corpus-miss.
    // Default false. Requires `corrective: true` (it is the corpus-miss branch of
    // the corrective flow) AND a server-configured LOOPKNOWLEDGE_TAVILY_API_KEY.
    corrective_web_fallback: z.boolean().default(false),
    // M10 (T1.3/T2.3): activated retrieval knobs, identical to /v1/retrievals.
    recency_bias: z.boolean().default(false),
    max_chunks_per_document: z.number().int().min(1).max(50).optional(),
  })
  .strict();

type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

export interface AnswersRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly pipeline: Pipeline;
  /** M5 rag-analytics: fail-soft event sink. When absent, no analytics recorded. */
  readonly analyticsSink?: AnalyticsSink;
  /** M9 caching layer: exact answer cache. When absent OR a no-op cache,
   * every request runs the pipeline (today's behavior). */
  readonly cache?: Cache;
  /** M9 semantic cache (ADR D3): present ONLY when LOOPKNOWLEDGE_SEMANTIC_CACHE=on.
   * When set, an exact-cache miss falls through to a cosine-similarity lookup
   * over prior cached answers in the same (workspace, collection, epoch)
   * namespace. OFF by default (absent). */
  readonly semanticEmbedder?: Embedder;
  /** M9 review DC-HIGH-2: deployment tag (LLM provider/model + answer prompt
   * version) folded into the answer-cache key so a model/prompt change never
   * serves a stale-model answer. Defaults to a provider+version tag in app.ts. */
  readonly answerModelTag?: string;
  /** ROADMAP-v7 M0 query router: when present (LOOPKNOWLEDGE_QUERY_ROUTER on), a request
   * that OMITS `strategy` has its strategy auto-selected from the question class
   * (global_sensemaking → 'global'). Absent → the router is a no-op (byte-identical). */
  readonly queryClassifier?: QueryClassifier;
  /** r4-api-observability / ROADMAP-v7 M5: structured logger for the retriever-fallback
   * log line (shared with the streaming sibling). Absent → the fallback is metered on the
   * analytics event only (no log). */
  readonly logger?: Logger;
}

/** Answer-cache TTL (ms). Answers are invalidated structurally by the
 * collection epoch (D2), so the TTL is just a memory/staleness backstop. */
const ANSWER_CACHE_TTL_MS = 3_600_000; // 1h

/** Semantic-cache cosine threshold. High by default (D3) — only near-identical
 * queries reuse, protecting faithfulness (the M2 gate validates this). */
const SEMANTIC_THRESHOLD = 0.97;

/** What the answer cache stores: the Answer + the live-path baseline latency
 * (for EC-4 saved_latency_ms on a hit). */
interface CachedAnswer {
  readonly answer: Answer;
  readonly baseline_ms: number;
}

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route def.
// Exported + registered UNCONDITIONALLY in app.ts so the public spec documents
// /v1/answers even when the pipeline is not configured at runtime (the live
// handler below is mounted conditionally; the contract is not).
const oaErr = oz.object({ error: oz.string() }).passthrough();
export const answersRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/answers', security: [{ bearerAuth: [] }], tags: ['answers'],
    request: { body: { content: { 'application/json': { schema: oz.object({ question: oz.string(), collection_id: oz.string(), strategy: oz.enum(['vector', 'keyword', 'hybrid', 'graph', 'global']).optional().openapi({ description: 'M23: retriever selection on the ask path (vector/keyword/hybrid/graph/global). Default vector. graph + global fail-close to vector when the graph store is empty or traversal errors.' }), top_k: oz.number().optional(), rerank: oz.boolean().optional(), rerank_top_n: oz.number().optional(), self_check: oz.boolean().optional(), corrective: oz.boolean().optional(), corrective_web_fallback: oz.boolean().optional(), recency_bias: oz.boolean().optional().openapi({ description: 'M10: bias retrieval toward recently-ingested chunks. Default false.' }), max_chunks_per_document: oz.number().optional().openapi({ description: 'M10: cap chunks per document (1..50).' }) }) } } } },
    responses: {
      200: { description: 'RAG answer. When `rerank=true`, retrieved chunks are reordered by the configured reranker (`rerank_score` populated) before answer synthesis; the chunk `score` field remains the pre-rerank retrieval score. NOTE: the deployment-default reranker is a passthrough stub (identity order — sets `rerank_score = score`); a real cross-encoder reorders only when the server is started with `LOOPKNOWLEDGE_RERANKER=local`. When `self_check=true`, the response `confidence` field is populated (`high` = grounded on first try, `medium` = grounded after one corrective regeneration, `low` = still ungrounded); a grader failure leaves `confidence` absent (fail-soft). When `corrective=true` (CRAG), an irrelevant retrieval triggers one query-rewrite + re-retrieve before answer synthesis (fail-soft: keeps the original chunks if the rewrite finds nothing). When `corrective_web_fallback=true` (requires `corrective=true` AND a server-configured `LOOPKNOWLEDGE_TAVILY_API_KEY`), a genuine corpus-miss (rewrite + re-retrieve still finds nothing) falls back to a Tavily web search; web-sourced chunks carry `metadata.source="web"` and `document_name`=the source URL (fail-soft: keeps the corpus result on any web failure).', content: { 'application/json': { schema: oz.object({}).passthrough() } } },
      400: { description: 'Empty question / invalid JSON', content: { 'application/json': { schema: oaErr } } },
      404: { description: 'Collection not found', content: { 'application/json': { schema: oaErr } } },
      422: { description: 'Validation error', content: { 'application/json': { schema: oaErr } } },
      503: { description: 'LLM / embedder / retrieval infra unavailable', content: { 'application/json': { schema: oaErr } } },
    },
  }),
];

export function registerAnswersRoutes(
  app: OpenAPIHono,
  deps: AnswersRoutesDeps,
): void {
  const { pipeline } = deps;

  // OpenAPI registration happens unconditionally in app.ts (see answersRouteDefs
  // export) — here we only mount the live handler.
  app.post('/v1/answers', requireScopeOnPrincipal('rag:read'), async (c) => {
    const startedAt = Date.now(); // M5: in-handler latency
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonErr(c, 400, { error: 'invalid_json' });
    }

    const parsed = AnswerRequestSchema.safeParse(body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const path = firstIssue?.path.join('.') ?? '';
      if (path === 'collection_id') {
        return jsonErr(c, 422, { error: 'invalid_collection_id' });
      }
      return jsonErr(c, 422, {
        error: 'invalid_request',
        detail: firstIssue?.message ?? 'validation failed',
        path,
      });
    }
    const req: AnswerRequest = parsed.data;

    if (req.question.trim().length === 0) {
      return jsonErr(c, 400, { error: 'empty_question' });
    }

    // ROADMAP-v7 M0 — query router: when enabled AND the caller OMITTED `strategy`, classify the
    // question and auto-select one (global_sensemaking → 'global'; else keep the default). Explicit
    // strategy always wins; a classifier error fails soft to the default (ADR-M0-2/M0-3). Computed
    // BEFORE the cache key so the effective strategy discriminates the cache (a global answer must
    // never be served for a vector key).
    const callerOmittedStrategy = (body as { strategy?: unknown }).strategy === undefined;
    const routerDecision = await routeStrategy(deps.queryClassifier, callerOmittedStrategy, req.question);
    const effectiveStrategy = routerDecision.strategy ?? req.strategy;
    // v7 M5 — the privacy-clean router-decision trace for a CACHE HIT, present ONLY when the router
    // ran (off / explicit strategy → undefined → omitted → byte-identical, ADR-M5-5). A cache hit
    // SKIPS retrieval, so there is no retriever fallback to observe on that path (undefined). The
    // LIVE path rebuilds the trace WITH the observed retriever fallback (below).
    const cachedRouterTrace = buildRouterTrace(routerDecision, effectiveStrategy, undefined);

    const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, {
        error: 'collection_not_found',
        id: req.collection_id,
      });
    }

    try {
      // M9 exact answer cache: key includes the collection epoch, so a corpus
      // mutation (which bumps the epoch) makes prior answers unreachable. The
      // cache is fail-open (a get/set error falls through to the live path).
      const ck =
        deps.cache !== undefined
          ? answerCacheKey({
              workspaceId: getPrincipal(c).workspaceId,
              collectionId: req.collection_id,
              epoch: collection.cache_epoch,
              // M23 (D2): strategy discriminates the answer cache key — a graph
              // answer must never be served for a vector request over the same corpus.
              strategy: effectiveStrategy,
              query: req.question,
              top_k: req.top_k,
              rerank: req.rerank,
              ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
              self_check: req.self_check,
              corrective: req.corrective,
              corrective_web_fallback: req.corrective_web_fallback,
              ...(deps.answerModelTag !== undefined ? { modelTag: deps.answerModelTag } : {}),
            })
          : undefined;

      if (deps.cache !== undefined && ck !== undefined) {
        const cached = await deps.cache.get<CachedAnswer>(ck.ns, ck.key).catch(() => undefined);
        if (cached !== undefined) {
          // EC-2: re-validate the cached value; a shape mismatch is treated as a
          // MISS (fall through), never a throw on a hit.
          const valid = AnswerSchema.safeParse(cached.answer);
          if (valid.success) {
            const hitLatency = Date.now() - startedAt;
            const resultCount = valid.data.retrieved_chunks?.length ?? 0;
            // EC-4 + review INFO: clamp ≥ 0 and guard a missing/NaN baseline.
            const baseline = typeof cached.baseline_ms === 'number' ? cached.baseline_ms : hitLatency;
            void recordAnalyticsSafe(deps.analyticsSink, {
              workspace_id: getPrincipal(c).workspaceId,
              collection_id: req.collection_id,
              operation: 'answer',
              top_k: req.top_k,
              rerank: req.rerank,
              recency_bias: req.recency_bias,
              ...(req.max_chunks_per_document !== undefined ? { max_chunks_per_document: req.max_chunks_per_document } : {}),
              self_check: req.self_check,
              corrective: req.corrective,
              web_fallback_used: usedWebFallback(valid.data),
              result_count: resultCount,
              empty_retrieval: resultCount === 0,
              latency_ms: hitLatency,
              confidence: valid.data.confidence,
              cache_hit: true,
              saved_latency_ms: Math.max(0, baseline - hitLatency),
            });
            // Review LOW: mint a FRESH trace_id + timestamps on a hit so distinct
            // requests don't share one trace_id (matches the retrievals handler).
            return c.json({
              ...valid.data,
              trace_id: makeId('trc'),
              updated_at: new Date().toISOString(),
              // v7 M5 — the decision trace, present only when the router ran (ADR-M5-5).
              ...(cachedRouterTrace !== undefined ? { router: cachedRouterTrace } : {}),
            });
          }
          // invalid shape → fall through to live (treat as miss).
        }
      }

      // M9 semantic cache (D3, OFF unless LOOPKNOWLEDGE_SEMANTIC_CACHE=on): after an
      // exact miss, embed the normalized query and reuse a cosine-similar cached
      // answer in the SAME (workspace, collection, epoch) namespace (EC-6).
      // Review DC-MEDIUM: the namespace ALSO discriminates the answer-affecting
      // params (top_k/rerank/self_check/corrective/model) so a semantic hit never
      // reuses an answer generated under different generation parameters.
      const semParamsTag =
        deps.cache !== undefined && deps.semanticEmbedder !== undefined
          ? answerCacheKey({
              workspaceId: getPrincipal(c).workspaceId,
              collectionId: req.collection_id,
              epoch: collection.cache_epoch,
              // M23 (D2): strategy discriminates the answer cache key — a graph
              // answer must never be served for a vector request over the same corpus.
              strategy: effectiveStrategy,
              query: '', // param-only discriminator (query handled by similarity)
              top_k: req.top_k,
              rerank: req.rerank,
              ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
              self_check: req.self_check,
              corrective: req.corrective,
              corrective_web_fallback: req.corrective_web_fallback,
              ...(deps.answerModelTag !== undefined ? { modelTag: deps.answerModelTag } : {}),
            }).key.slice(0, 16)
          : undefined;
      const semNs =
        deps.cache !== undefined && deps.semanticEmbedder !== undefined && semParamsTag !== undefined
          ? `${semanticNamespace(getPrincipal(c).workspaceId, req.collection_id, collection.cache_epoch)}:${semParamsTag}`
          : undefined;
      let queryVec: number[] | undefined;
      if (deps.cache !== undefined && deps.semanticEmbedder !== undefined && semNs !== undefined) {
        // Fail-open: a semantic-embed failure (provider down) skips the optional
        // lookup and falls through to the live pipeline — which surfaces the
        // provider error properly if it is genuinely down (no wrong answer served).
        queryVec = await deps.semanticEmbedder.embed(req.question.trim().replace(/\s+/g, ' ')).catch(() => undefined);
        if (queryVec !== undefined) {
          const semHit = await semanticLookup<Answer>(deps.cache, semNs, queryVec, SEMANTIC_THRESHOLD);
          if (semHit !== undefined) {
            const valid = AnswerSchema.safeParse(semHit);
            if (valid.success) {
              const hitLatency = Date.now() - startedAt;
              const resultCount = valid.data.retrieved_chunks?.length ?? 0;
              void recordAnalyticsSafe(deps.analyticsSink, {
                workspace_id: getPrincipal(c).workspaceId,
                collection_id: req.collection_id,
                operation: 'answer',
                top_k: req.top_k,
                rerank: req.rerank,
                recency_bias: req.recency_bias,
                ...(req.max_chunks_per_document !== undefined ? { max_chunks_per_document: req.max_chunks_per_document } : {}),
                self_check: req.self_check,
                corrective: req.corrective,
                web_fallback_used: usedWebFallback(valid.data),
                result_count: resultCount,
                empty_retrieval: resultCount === 0,
                latency_ms: hitLatency,
                confidence: valid.data.confidence,
                cache_hit: true,
              });
              return c.json({
                ...valid.data,
                // v7 M5 — the decision trace, present only when the router ran (ADR-M5-5).
                ...(cachedRouterTrace !== undefined ? { router: cachedRouterTrace } : {}),
              });
            }
          }
        }
      }

      // ROADMAP-v7 M5 — per-request retriever-fallback recorder. Threaded into the pipeline via
      // AnswerOptions.onRetrieverFallback → queryImpl → the dispatcher's graph/global→vector
      // fallback, so the previously-unobservable answer-path fallback is now VISIBLE. Request-scoped
      // (never shared). Params typed to the core observer contract (`string`); the dispatcher only
      // ever supplies `from ∈ {'graph','global'}` + a `RetrieverFallbackReason`.
      let retrieverFallback: { from: string; reason: string } | undefined;
      const onRetrieverFallback: RetrieverFallbackObserver = (from, reason): void => {
        retrieverFallback = { from, reason };
        // Structured, privacy-clean log (NO question text) so ops see the fallback on the answer path.
        deps.logger?.info({ from, reason }, 'retriever_fallback');
      };
      const answer = await pipeline.answer(req.question, {
        top_k: req.top_k,
        // M23 — honor the selected retriever; the pipeline's dispatcher routes it
        // (graph + global fail-close to vector). Default 'vector' via the schema.
        strategy: effectiveStrategy,
        collection: req.collection_id,
        // issue #61 — 2nd-layer tenant isolation from the resolved Principal (never the body).
        workspaceId: getPrincipal(c).workspaceId,
        rerank: req.rerank,
        ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
        // M10 — thread the activated retrieval knobs to the retrieve stage.
        recency_bias: req.recency_bias,
        ...(req.max_chunks_per_document !== undefined
          ? { max_chunks_per_document: req.max_chunks_per_document }
          : {}),
        self_check: req.self_check,
        corrective: req.corrective,
        corrective_web_fallback: req.corrective_web_fallback,
        // v7 M5 — observe a graph/global→vector fallback inside the pipeline's retrieve stage.
        onRetrieverFallback,
      });
      const liveLatency = Date.now() - startedAt;
      // Store on miss (fail-open). Persist the baseline latency for EC-4.
      if (deps.cache !== undefined && ck !== undefined) {
        void deps.cache
          .set(ck.ns, ck.key, { answer, baseline_ms: liveLatency } satisfies CachedAnswer, ANSWER_CACHE_TTL_MS)
          .catch(() => undefined);
      }
      // M9 semantic store: index this (queryVec → answer) for future similarity
      // reuse (only when the semantic cache is enabled + the query embedded).
      if (deps.cache !== undefined && semNs !== undefined && queryVec !== undefined) {
        void semanticStore(deps.cache, semNs, queryVec, answer, ANSWER_CACHE_TTL_MS);
      }
      // M5 rag-analytics: fire-and-forget, fail-soft, privacy-clean event (NO
      // question text). `void` keeps the INSERT off the response hot path;
      // `recordAnalyticsSafe` swallows errors (no unhandled rejection). ADR D2 refined.
      const resultCount = answer.retrieved_chunks?.length ?? 0;
      void recordAnalyticsSafe(deps.analyticsSink, {
        workspace_id: getPrincipal(c).workspaceId,
        collection_id: req.collection_id,
        operation: 'answer',
        top_k: req.top_k,
        rerank: req.rerank,
        recency_bias: req.recency_bias,
        ...(req.max_chunks_per_document !== undefined ? { max_chunks_per_document: req.max_chunks_per_document } : {}),
        self_check: req.self_check,
        corrective: req.corrective,
        web_fallback_used: usedWebFallback(answer),
        result_count: resultCount,
        empty_retrieval: resultCount === 0,
        latency_ms: liveLatency,
        confidence: answer.confidence,
        prompt_tokens: answer.usage?.prompt_tokens,
        completion_tokens: answer.usage?.completion_tokens,
        total_tokens: answer.usage?.total_tokens,
        cache_hit: false,
        // v7 M0 — the router decision, when it ran (absent when the router is off or the caller was explicit).
        ...(routerDecision.routerClass !== undefined ? { query_router_class: routerDecision.routerClass } : {}),
        // v7 M0/M5 — the fallback is VISIBLE + carries a reason (parity with /v1/retrievals). Priority:
        // a RETRIEVER fallback (M5 — graph/global→vector, now observable on the answer path) reports its
        // reason; else the M0 classifier-error fallback reports `classifier_error`. Either fires one flag.
        ...(retrieverFallback !== undefined
          ? { query_router_fallback: true, query_router_fallback_reason: retrieverFallback.reason }
          : routerDecision.fallback === true
            ? { query_router_fallback: true, query_router_fallback_reason: 'classifier_error' }
            : {}),
      });
      // v7 M5 — rebuild the trace WITH the observed retriever fallback so the response
      // `router.fell_back` / `router.reason` reflect a graph/global→vector fallback on the answer path.
      const liveRouterTrace = buildRouterTrace(routerDecision, effectiveStrategy, retrieverFallback);
      return c.json({
        ...answer,
        // v7 M5 — the decision trace, present only when the router ran (ADR-M5-5).
        ...(liveRouterTrace !== undefined ? { router: liveRouterTrace } : {}),
      });
    } catch (err) {
      const mapped = mapDomainErrorToResponse(c, err);
      if (mapped !== undefined) return mapped;
      throw err;
    }
  });
}
