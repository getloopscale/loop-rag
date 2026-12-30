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
import { makeId } from 'looprag-contract/_shared';
import { type Answer, AnswerSchema } from 'looprag-contract/answer';
import {
  type Cache,
  answerCacheKey,
  semanticLookup,
  semanticNamespace,
  semanticStore,
} from 'looprag-core/caches';
import type { Embedder } from 'looprag-core/embedders';
import type { Pipeline } from 'looprag-core/pipeline';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { classifyAnswerFailureOutcome } from '../resilience/answer-outcome.js';
import {
  NOOP_RECORDER,
  type ExternalCallOutcome,
  type ExternalCallRecorder,
} from '../resilience/external-call-metrics.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { Logger } from '../shared/logger.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';
import type { AskedQuestions } from '../store/asked-questions.js';
import type { DescribeCitations } from '../store/cited-documents.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type { ReaderTag } from '../store/document-readers.js';

import { prepareAnswer } from './_internal/answer-request.js';
import { furtherStrategy } from './_internal/further-strategy.js';
import { mapDomainErrorToResponse } from './_internal/helpers.js';
import { keepQuestion } from './_internal/keep-question.js';
import {
  DEFAULT_ANSWER_DEADLINE_MS,
  RequestAbortedError,
  isAbortError,
  withRequestDeadline,
} from './_internal/request-deadline.js';

/** M3 crag-web-fallback runtime metric: true when the answer was grounded on
 * web-sourced chunks (the corpus-miss branch fired AND the web helped). Derived
 * from the chunk metadata (`source === 'web'`, stamped by the Tavily adapter) so
 * no pipeline signature change is needed. Shared by answers.ts + answers-stream.ts. */
export function usedWebFallback(answer: Answer): boolean {
  return answer.retrieved_chunks?.some((ch) => ch.metadata?.['source'] === 'web') ?? false;
}

export interface AnswersRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly pipeline: Pipeline;
  /** False when the service has no reranker: a request that asks for one is then refused. */
  readonly canRerank?: boolean;
  /** M5 rag-analytics: fail-soft event sink. When absent, no analytics recorded. */
  readonly analyticsSink?: AnalyticsSink;
  /** Adds to the citations what they say of their documents. Absent without a database. */
  readonly describeCitations?: DescribeCitations | undefined;
  /** Where the questions are kept. Absent without a database. */
  readonly questions?: AskedQuestions | undefined;
  /** M9 caching layer: exact answer cache. When absent OR a no-op cache,
   * every request runs the pipeline (today's behavior). */
  readonly cache?: Cache;
  /** M9 semantic cache (ADR D3): present ONLY when LOOPRAG_SEMANTIC_CACHE=on.
   * When set, an exact-cache miss falls through to a cosine-similarity lookup
   * over prior cached answers in the same (workspace, collection, epoch)
   * namespace. OFF by default (absent). */
  readonly semanticEmbedder?: Embedder;
  /** M9 review DC-HIGH-2: deployment tag (LLM provider/model + answer prompt
   * version) folded into the answer-cache key so a model/prompt change never
   * serves a stale-model answer. Defaults to a provider+version tag in app.ts. */
  readonly answerModelTag?: string;
  /** r4-api-observability / ROADMAP-v7 M5: structured logger for the retriever-fallback
   * log line (shared with the streaming sibling). Absent → the fallback is metered on the
   * analytics event only (no log). */
  readonly logger?: Logger;
  /** Keeps the cached answers of one reader from another (#380). */
  readonly readerTag?: ReaderTag | undefined;
  /** v9-M3 T0.2 (ADR D1): absolute request deadline, in ms, for the whole logical
   * `/v1/answers` call. OPTIONAL and defaulted on purpose — the SSE sibling imports
   * this very type (`answers-stream.ts:239`), so a required field would force it to
   * change for a feature it does not use (EC-8). Absent → `DEFAULT_ANSWER_DEADLINE_MS`. */
  readonly answerDeadlineMs?: number;
  /** v9-M3 T1.2 (ADR D4): per-provider outcome recorder. Absent → `NOOP_RECORDER`, so
   * every existing test and the SSE sibling need no telemetry stub. */
  readonly externalCalls?: ExternalCallRecorder;
  /** v9-M3 T1.2: the metered LLM provider this deployment answers with, resolved at the
   * composition root. It is the label the outcome is counted under — the handler must
   * not guess it, and `app.ts` already derives the same value for `answerModelTag`. */
  readonly answerProvider?: string;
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
export const answerScopeFields = {
  collection_id: oz.string().optional().openapi({ description: 'The collection to search. Without it and without `collection_ids`, every collection of the workspace is searched.' }),
  collection_ids: oz.array(oz.string()).optional().openapi({ description: 'Several collections to search, up to 100.' }),
  previous_turns: oz.array(oz.object({ question: oz.string(), answer: oz.string() })).optional().openapi({ description: 'The conversation so far, the oldest first, up to 20 turns. The question is rewritten into one that stands on its own, which is searched anew and comes back as `searched_question`.' }),
};
export const answersRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/answers', security: [{ bearerAuth: [] }], tags: ['answers'],
    request: { body: { content: { 'application/json': { schema: oz.object({ question: oz.string(), ...answerScopeFields, strategy: oz.enum(['vector', 'keyword', 'hybrid']).optional().openapi({ description: "Retriever selection on the ask path (vector/keyword/hybrid). Default vector. 'graph' and 'global' were REMOVED in v9-M2 (ADR 0009); sending either returns 422 naming the removal." }), top_k: oz.number().optional(), rerank: oz.boolean().optional(), rerank_top_n: oz.number().optional(), self_check: oz.boolean().optional(), corrective: oz.boolean().optional(), corrective_web_fallback: oz.boolean().optional(), recency_bias: oz.boolean().optional().openapi({ description: 'M10: bias retrieval toward recently-ingested chunks. Default false.' }), max_chunks_per_document: oz.number().optional().openapi({ description: 'M10: cap chunks per document (1..50).' }) }) } } } },
    responses: {
      200: { description: 'RAG answer. `collection_ids` has the collections that were searched. `has_sources` is false when the answer cites no passage. `outcome` is `answered`, or `no_evidence` when the documents have no answer to the question: `answer` then says so in the language of the question (English, Portuguese or Spanish; English for any other), `citations` is empty and `retrieved_chunks` has the closest passages, if any. Of the `top_k` passages found, the model first chooses those it needs, and asks for up to three further searches when something is missing, twice at most; `retrieved_chunks` has the chosen passages, and then the ones next to them in the same document, with a `score` of 0. When `rerank=true`, retrieved chunks are reordered by the configured reranker (`rerank_score` populated) before answer synthesis; the chunk `score` field remains the pre-rerank retrieval score. A server started without `LOOPRAG_RERANKER=local` has no reranker and answers 422 `reranker_not_configured`. When `self_check=true`, the response `confidence` field is populated (`high` = grounded on first try, `medium` = grounded after one corrective regeneration, `low` = still ungrounded); a grader failure leaves `confidence` absent (fail-soft). When `corrective=true` (CRAG), an irrelevant retrieval triggers one query-rewrite + re-retrieve before answer synthesis (fail-soft: keeps the original chunks if the rewrite finds nothing). When `corrective_web_fallback=true` (requires `corrective=true` AND a server-configured `LOOPRAG_TAVILY_API_KEY`), a genuine corpus-miss (rewrite + re-retrieve still finds nothing) falls back to a Tavily web search; web-sourced chunks carry `metadata.source="web"` and `document_name`=the source URL (fail-soft: keeps the corpus result on any web failure).', content: { 'application/json': { schema: oz.object({}).passthrough() } } },
      400: { description: 'Empty question / invalid JSON', content: { 'application/json': { schema: oaErr } } },
      404: { description: 'Collection not found', content: { 'application/json': { schema: oaErr } } },
      408: { description: 'The client disconnected before the answer was ready (v9-M3 T0.2). Upstream provider work is cancelled; the body is empty because there is no longer a caller to read it.' },
      422: { description: 'Validation error', content: { 'application/json': { schema: oaErr } } },
      429: { description: 'The circuit breaker for the answering LLM provider is OPEN, so the call was SHED — the provider was never contacted (v9-M3 T2.2, ADR D2/D3). Scoped to `(provider, workspace)`, so another tenant is unaffected. A 4xx rather than a 5xx on purpose: nothing broke here, and a client library retrying a 5xx immediately would resend exactly the traffic being shed. Back off and retry after `Retry-After` seconds. Body carries `provider` and `state`.', content: { 'application/json': { schema: oaErr } } },
      503: { description: 'LLM / embedder / retrieval infra unavailable', content: { 'application/json': { schema: oaErr } } },
      504: { description: 'The absolute request deadline elapsed before the answer completed (v9-M3 T0.2, ADR D1). Distinct from 503: the provider did not fail, it did not finish in time. Upstream work is cancelled. The ceiling is `LOOPRAG_ANSWER_DEADLINE_MS` (default 300000 ms); the response echoes it as `deadline_ms`.', content: { 'application/json': { schema: oaErr } } },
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

    // v9-M3 T0.2 (ADR D1) — read the client signal EAGERLY, before anything else.
    // `@hono/node-server@1.19.14` creates the request AbortController LAZILY
    // (`dist/index.mjs:117`: `this[abortControllerKey] ||= new AbortController()`)
    // and its client-close handler is a no-op guarded by `if (abortController)`
    // (`:591-592`). Reading `.signal` late — or only inside the catch — means the
    // controller never exists when the client goes away, so the disconnect aborts
    // NOTHING and the upstream LLM call keeps burning tokens for a caller that left.
    // This read is what arms the whole mechanism; it is not stylistic.
    const clientSignal = c.req.raw.signal;

    // Negative case: a caller that is already gone must not reach ANY provider —
    // the same guard `tavily-web-search.ts:101` applies before its own call.
    // 408 (not a 200-shaped body) because there is nobody left to read a payload.
    if (clientSignal.aborted) return c.body(null, 408);

    const prepared = await prepareAnswer(c, deps);
    if (prepared instanceof Response) return prepared;
    const { req, searched } = prepared;
    const oneCollection = searched.ids.length === 1 ? { collection_id: searched.ids[0] } : {};
    /** The answer as it goes out, once its question is kept. */
    const reply = async (answer: Answer): Promise<Response> => {
      await keepQuestion(deps, c, searched.ids, req.question, answer);
      const citations = (await deps.describeCitations?.(getPrincipal(c).workspaceId, answer.citations)) ?? answer.citations;
      return c.json({ ...answer, citations, collection_ids: searched.ids });
    };

    // v9-M2 (ADR D7): the query router is removed. The caller's strategy (or the schema
    // default 'vector') IS the effective strategy — no intercept, no per-request classify call.
    const effectiveStrategy = req.strategy;

    // v9-M3 T0.2 — arm the deadline once the request is known to be servable. It
    // covers every external call the handler can make from here (the semantic-cache
    // embed and the pipeline); the two reads above it are local (validation + a
    // repository lookup), so the ceiling still bounds all metered work.
    const deadline = withRequestDeadline(clientSignal, deps.answerDeadlineMs ?? DEFAULT_ANSWER_DEADLINE_MS);

    // v9-M3 T1.2 (ADR D4) — one outcome per logical call, so the per-provider ERROR
    // RATE that T2.2's breaker threshold must be derived from is a measurement rather
    // than a guess. Recording only failures would give a count, not a rate, so the
    // success path records too. `recorded` guards the finally: a client that vanished
    // is not a provider outcome and must not pollute the denominator.
    const recorder = deps.externalCalls ?? NOOP_RECORDER;
    const provider = deps.answerProvider ?? 'unknown';
    let outcome: ExternalCallOutcome | undefined;

    try {
      // M9 exact answer cache: key includes the collection epoch, so a corpus
      // mutation (which bumps the epoch) makes prior answers unreachable. The
      // cache is fail-open (a get/set error falls through to the live path).
      const ck =
        deps.cache !== undefined
          ? answerCacheKey({
              workspaceId: getPrincipal(c).workspaceId,
              collectionId: searched.cacheId,
              epoch: searched.epoch,
              // M23 (D2): strategy discriminates the answer cache key — a graph
              // answer must never be served for a vector request over the same corpus.
              strategy: effectiveStrategy,
              query: req.question,
              ...(req.previous_turns.length > 0 ? { previous_turns: req.previous_turns } : {}),
              recency_bias: req.recency_bias,
              max_chunks_per_document: req.max_chunks_per_document,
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
              ...oneCollection,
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
            // A fresh id and trace on a hit: two people who ask the same do not share an answer to rate.
            return reply({ ...valid.data, id: makeId('ans'), trace_id: makeId('trc'), updated_at: new Date().toISOString() });
          }
          // invalid shape → fall through to live (treat as miss).
        }
      }

      // M9 semantic cache (D3, OFF unless LOOPRAG_SEMANTIC_CACHE=on): after an
      // exact miss, embed the normalized query and reuse a cosine-similar cached
      // answer in the SAME (workspace, collection, epoch) namespace (EC-6).
      // Review DC-MEDIUM: the namespace ALSO discriminates the answer-affecting
      // params (top_k/rerank/self_check/corrective/model) so a semantic hit never
      // reuses an answer generated under different generation parameters.
      const semParamsTag =
        // A question that points back to another one is not like the others that have the same words.
        deps.cache !== undefined && deps.semanticEmbedder !== undefined && req.previous_turns.length === 0
          ? answerCacheKey({
              workspaceId: getPrincipal(c).workspaceId,
              collectionId: searched.cacheId,
              epoch: searched.epoch,
              // M23 (D2): strategy discriminates the answer cache key — a graph
              // answer must never be served for a vector request over the same corpus.
              strategy: effectiveStrategy,
              query: '', // param-only discriminator (query handled by similarity)
              recency_bias: req.recency_bias,
              max_chunks_per_document: req.max_chunks_per_document,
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
          ? `${semanticNamespace(getPrincipal(c).workspaceId, searched.cacheId, searched.epoch)}:${semParamsTag}`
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
                ...oneCollection,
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
              return reply({ ...valid.data, id: makeId('ans') });
            }
          }
        }
      }

      // v9-M3 T0.2 — race the pipeline against the deadline. `signal` is threaded
      // into `pipeline.answer` (already forwarded to the LLM at
      // `pipeline/answer.ts:53`) so a cooperative provider stops immediately; the
      // race is what bounds a provider that ignores its signal.
      const answer = await Promise.race([pipeline.answer(req.question, {
        signal: deadline.signal,
        top_k: req.top_k,
        // Honor the selected retriever; the pipeline's dispatcher routes it.
        // Default 'vector' via the schema.
        strategy: effectiveStrategy,
        ...furtherStrategy(req),
        collection: searched.collection,
        previous_turns: req.previous_turns,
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
      }), deadline.expired]);
      // With nothing found, no model was called, and there is nothing to count for the provider.
      const modelCalled = answer.outcome !== 'no_evidence' || (answer.retrieved_chunks?.length ?? 0) > 0;
      if (modelCalled) outcome = 'success';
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
        ...oneCollection,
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
      });
      return reply(answer);
    } catch (err) {
      // v9-M3 T0.2 — an abort is NOT an unexpected failure, so it must never reach
      // the generic re-throw and surface as a 500 (`error-handling.md § 2`: errors are
      // explicit and typed). The two causes get distinguishable outcomes:
      //   - client disconnected → nobody is left to read a body; answer bodyless.
      //   - deadline exceeded   → a typed 504 the caller can back off on, and which
      //     is distinguishable from a provider failure (503) in the logs and, from
      //     T1.2 onward, in the metrics.
      // A bare AbortError is handled too: once the merged signal fires, a cooperative
      // provider may reject before the race's own branch is scheduled.
      if (err instanceof RequestAbortedError || isAbortError(err)) {
        const clientGone =
          err instanceof RequestAbortedError ? err.reason === 'client_disconnected' : clientSignal.aborted;
        // A client that hung up is OUR caller leaving, not the provider misbehaving —
        // counting it would inflate the error rate the breaker threshold is derived
        // from, and shift the threshold for a reason unrelated to provider health.
        if (!clientGone) outcome = 'deadline_exceeded';
        return clientGone
          ? c.body(null, 408)
          : jsonErr(c, 504, { error: 'deadline_exceeded', deadline_ms: deps.answerDeadlineMs ?? DEFAULT_ANSWER_DEADLINE_MS });
      }
      // Only failures that are genuinely EXTERNAL-PROVIDER failures are counted. A
      // `PipelineError` (our own orchestration) or a `RetrieverError` (Postgres) says
      // nothing about provider health; counting either would pollute the error rate
      // T2.2's breaker threshold is derived from. `undefined` means "not a provider
      // failure" — see `classifyAnswerFailureOutcome`.
      outcome = classifyAnswerFailureOutcome(err);
      const mapped = mapDomainErrorToResponse(c, err);
      if (mapped !== undefined) {
        // The kinds of the errors, and not their messages, which can have the text of the question.
        const kindOf = (error: unknown): string | undefined => (error instanceof Error ? error.name : undefined);
        deps.logger?.warn(
          { workspace_id: getPrincipal(c).workspaceId, error_name: kindOf(err), cause_name: kindOf((err as Error).cause) },
          'answer.failed',
        );
        return mapped;
      }
      throw err;
    } finally {
      // Timer hygiene: without this a pending timer per in-flight request keeps the
      // event loop alive and retains the closure until it fires.
      deadline.clear();
      if (outcome !== undefined) {
        recorder.record({
          provider,
          outcome,
          attempt: 0,
          max: 1,
          latencyMs: Date.now() - startedAt,
          workspaceId: getPrincipal(c).workspaceId,
        });
      }
    }
  });
}
