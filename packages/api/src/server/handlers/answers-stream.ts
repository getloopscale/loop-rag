/**
 * POST /v1/answers/stream — Server-Sent Events streaming RAG answers
 * (r4-api-answers-streaming T1.1).
 *
 * Bridges the lib's `pipeline.answerStream` (R3.3 — yields `delta`* → `citations`
 * → `done`) to Hono's `streamSSE`, mapping each `AnswerDelta` to a typed SSE event
 * (`event: <delta.type>`, `data: <JSON>` — ADR D2). The non-streaming `/v1/answers`
 * sibling is untouched; both reuse `AnswerRequestSchema` for identical validation.
 *
 * Error model (ADR D3): deterministic request errors (invalid JSON, validation,
 * collection-not-found) are returned as normal JSON BEFORE the stream opens. Once
 * `streamSSE` commits 200 + headers, the HTTP status is frozen, so a failure during
 * generation is surfaced in-band as an `event: error` frame and the stream closes
 * (industry standard — OpenAI's streaming API does the same). `classifyStreamError`
 * always returns a code (default `internal_error`) so building the error frame never
 * throws (EC-2).
 *
 * Client disconnect (ADR D4 / EC-1): `stream.onAbort` aborts an `AbortController`
 * whose signal is passed to `answerStream` (LLM cost control — the lib honors
 * `opts.signal`); the write loop is guarded by `stream.aborted` so no `writeSSE` is
 * attempted after the client is gone. `X-Accel-Buffering: no` disables proxy
 * buffering so deltas reach the client immediately.
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';
import type { RetrievalStrategy } from '@usetheo/rag/contract/retrieval';
import { EmbedderError } from '@usetheo/rag/embedders';
import { LlmProviderError } from '@usetheo/rag/llm-providers';
import { PipelineError } from '@usetheo/rag/pipeline';
import type { Pipeline } from '@usetheo/rag/pipeline';
import { RerankerError } from '@usetheo/rag/rerankers';
import { RetrieverError } from '@usetheo/rag/retrievers';
import { streamSSE } from 'hono/streaming';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { buildRouterTrace, routeStrategy } from '../providers/query-router.js';
import { isInfraRetrieverError, jsonErr } from '../shared/handler-errors.js';
import type { Logger } from '../shared/logger.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';

import { AnswerRequestSchema, type AnswersRoutesDeps } from './answers.js';

/** The minimal SSE-writer surface `pumpAnswerStream` needs — a testable subset
 * of Hono's `SSEStreamingApi` so the bridge core can be unit-tested with a fake
 * stream (deterministic abort + write assertions) without a real connection. */
export interface SSEWriter {
  readonly aborted: boolean;
  onAbort(listener: () => void): void;
  writeSSE(message: { event?: string; data: string }): Promise<void>;
}

/** Validated streaming request shape (subset of AnswerRequest used by the pump). */
export interface AnswerStreamRequest {
  readonly question: string;
  readonly top_k: number;
  readonly collection_id: string;
  /** M23: retriever selection threaded to answerStream → queryImpl (graph fail-closes
   * to vector via the injected dispatcher, resolved before the first SSE token). */
  readonly strategy?: RetrievalStrategy;
  /** r4-api-reranking: opt-in rerank threaded to answerStream → queryImpl. */
  readonly rerank?: boolean;
  readonly rerank_top_n?: number;
  /** M0 self-rag-self-check: opt-in groundedness self-check; populates the
   * `confidence` field of the `done` SSE event. */
  readonly self_check?: boolean;
  /** M1 crag-corrective: opt-in corrective retrieval (relevance-gate + rewrite). */
  readonly corrective?: boolean;
  /** M3 crag-web-fallback: opt-in web search on a genuine corpus-miss. */
  readonly corrective_web_fallback?: boolean;
  /** M10: bias retrieval toward recently-ingested chunks (threaded to answerStream). */
  readonly recency_bias?: boolean;
  /** M10: cap chunks per document (threaded to answerStream). */
  readonly max_chunks_per_document?: number;
}

const oaErr = oz.object({ error: oz.string() }).passthrough();

// r4-api-openapi-public (register-only / security): OpenAPI def for the SSE route.
// Registered UNCONDITIONALLY in app.ts so the public spec documents it even when
// the pipeline is not configured at runtime (the live handler is pipeline-gated).
export const answersStreamRouteDefs = [
  createRoute({
    method: 'post',
    path: '/v1/answers/stream',
    security: [{ bearerAuth: [] }],
    tags: ['answers'],
    request: {
      body: {
        content: {
          'application/json': {
            schema: oz.object({
              question: oz.string(),
              collection_id: oz.string(),
              strategy: oz.enum(['vector', 'keyword', 'hybrid', 'graph', 'global']).optional().openapi({ description: 'M23: retriever selection on the streamed ask path (vector/keyword/hybrid/graph/global). Default vector. graph + global fail-close to vector; the retriever (incl. fallback) is resolved before the first SSE token.' }),
              top_k: oz.number().optional(),
              rerank: oz.boolean().optional(),
              rerank_top_n: oz.number().optional(),
              self_check: oz.boolean().optional(),
              corrective: oz.boolean().optional(),
              corrective_web_fallback: oz.boolean().optional(),
              recency_bias: oz.boolean().optional().openapi({ description: 'M10: bias retrieval toward recently-ingested chunks. Default false.' }),
              max_chunks_per_document: oz.number().optional().openapi({ description: 'M10: cap chunks per document (1..50).' }),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description:
          'SSE stream (text/event-stream). Frames: `event: delta` (0+, incremental text) → ' +
          '`event: citations` (1) → `event: done` (1, success terminator). A failure AFTER the ' +
          'stream opens is sent as `event: error` (the HTTP status is already 200, so infra failures ' +
          'are NOT returned as a 5xx for this route) — clients MUST treat a stream that ends without ' +
          '`event: done` as a failure. When `rerank=true`, retrieved chunks are reordered by the ' +
          'configured reranker (`rerank_score` populated in the `citations` event) before answer ' +
          'synthesis — the deployment-default reranker is a passthrough stub (identity order); a real ' +
          'cross-encoder reorders only when the server runs with `THEORAG_RERANKER=local`. The ' +
          '`event: error` `data` is `{"error": <code>}` where `<code>` is one of: `streaming_failed` ' +
          '(provider lacks streaming), `llm_unavailable`, `embedder_unavailable`, `retrieval_infra_error`, ' +
          '`retrieval_failed`, `rerank_infra_error`, `internal_error`. When `self_check=true`, the `done` ' +
          'frame `data` carries an optional `confidence` (`high` | `low`) — unlike the sync `/v1/answers` ' +
          'endpoint, the stream never returns `medium` because it does not regenerate (the answer is ' +
          'already delivered); a grader failure omits `confidence` (fail-soft).',
        content: { 'text/event-stream': { schema: oz.string() } },
      },
      400: { description: 'Empty question / invalid JSON', content: { 'application/json': { schema: oaErr } } },
      404: { description: 'Collection not found', content: { 'application/json': { schema: oaErr } } },
      422: { description: 'Validation error', content: { 'application/json': { schema: oaErr } } },
      // NOTE: no 503 — for this SSE route, infra failures occur AFTER the 200 commit
      // and surface as `event: error` (see the 200 description), never as an HTTP 5xx.
    },
  }),
];

/** Map a mid-stream domain error to a stable SSE `error` code. Default arm
 * (`internal_error`) guarantees the error frame is always well-formed (EC-2). */
function classifyStreamError(err: unknown): string {
  if (err instanceof PipelineError) return 'streaming_failed';
  if (err instanceof RetrieverError) {
    return isInfraRetrieverError(err) ? 'retrieval_infra_error' : 'retrieval_failed';
  }
  if (err instanceof LlmProviderError) return 'llm_unavailable';
  if (err instanceof EmbedderError) return 'embedder_unavailable';
  if (err instanceof RerankerError) return 'rerank_infra_error';
  return 'internal_error';
}

/**
 * Bridge `pipeline.answerStream` to an SSE writer. Extracted from the route
 * handler as a testable seam (ADR D3/D4 + EC-1/EC-2): wires client-disconnect →
 * AbortSignal, guards every write with `aborted`, and turns a mid-stream failure
 * into a single `event: error` frame. Never throws — observe-only.
 */
/** M5: optional analytics context for the stream pump. Emission is fail-soft and
 * happens EXACTLY ONCE at stream end (EC-2), even on abort/error. */
export interface StreamAnalyticsContext {
  readonly sink?: AnalyticsSink | undefined;
  readonly workspaceId: string;
  readonly startedAt: number;
  /** ROADMAP-v7 M0 — the router class assigned when it auto-selected the strategy (absent otherwise). */
  readonly routerClass?: string | undefined;
  /** ROADMAP-v7 M0 — true when the classifier errored and the stream proceeded on the default strategy. */
  readonly routerFallback?: boolean | undefined;
  /** ROADMAP-v7 M5 — structured logger for the retriever-fallback log line (absent → no log). */
  readonly logger?: Logger | undefined;
}

export async function pumpAnswerStream(
  stream: SSEWriter,
  pipeline: Pick<Pipeline, 'answerStream'>,
  req: AnswerStreamRequest,
  analytics?: StreamAnalyticsContext,
): Promise<void> {
  const ac = new AbortController();
  stream.onAbort(() => ac.abort());
  // M5: track privacy-clean outcome fields during the stream (NO question text).
  let resultCount = 0;
  let confidence: 'high' | 'medium' | 'low' | undefined;
  let webFallbackUsed = false;
  // ROADMAP-v7 M5 — record a graph/global→vector fallback observed inside the streamed retrieve
  // stage. Threaded into answerStream → queryImpl → the dispatcher observer. Metered on the event
  // at stream end (the X-Router-Trace header is already committed pre-stream, so the fallback cannot
  // appear there — HTTP headers precede the body; the metric is the observable signal).
  let retrieverFallback: { from: string; reason: string } | undefined;
  try {
    for await (const delta of pipeline.answerStream(req.question, {
      top_k: req.top_k,
      // M23 — forward the selected retriever; the dispatcher resolves it (incl.
      // graph→vector fallback) before the first token is yielded (D3).
      ...(req.strategy !== undefined ? { strategy: req.strategy } : {}),
      collection: req.collection_id,
      // issue #61 — 2nd-layer tenant isolation from the resolved Principal (via analytics ctx).
      ...(analytics?.workspaceId !== undefined ? { workspaceId: analytics.workspaceId } : {}),
      signal: ac.signal,
      rerank: req.rerank ?? false,
      ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
      // M10 (/review W-HIGH-1) — thread the activated retrieval knobs to the
      // streamed retrieve stage (previously accepted but silently dropped).
      recency_bias: req.recency_bias ?? false,
      ...(req.max_chunks_per_document !== undefined
        ? { max_chunks_per_document: req.max_chunks_per_document }
        : {}),
      self_check: req.self_check ?? false,
      corrective: req.corrective ?? false,
      corrective_web_fallback: req.corrective_web_fallback ?? false,
      // v7 M5 — observe the streamed graph/global→vector fallback (privacy-clean).
      onRetrieverFallback: (from, reason) => {
        retrieverFallback = { from, reason };
        analytics?.logger?.info({ from, reason }, 'retriever_fallback');
      },
    })) {
      if (delta.type === 'citations') {
        resultCount = delta.retrieved_chunks.length;
        // M3 runtime metric: web fallback fired iff a cited chunk is web-sourced.
        webFallbackUsed = delta.retrieved_chunks.some((ch) => ch.metadata?.['source'] === 'web');
      } else if (delta.type === 'done') confidence = delta.confidence;
      if (stream.aborted) break; // EC-1: never write after client disconnect
      await stream.writeSSE({ event: delta.type, data: JSON.stringify(delta) });
    }
  } catch (err) {
    if (!stream.aborted) {
      await stream.writeSSE({
        event: 'error',
        data: JSON.stringify({ error: classifyStreamError(err) }),
      });
    }
  } finally {
    // M5 rag-analytics (EC-2): emit ONCE, fail-soft. `generateStream` does not
    // surface token usage → streamed answers record null tokens (documented).
    if (analytics !== undefined) {
      await recordAnalyticsSafe(analytics.sink, {
        workspace_id: analytics.workspaceId,
        collection_id: req.collection_id,
        operation: 'answer',
        top_k: req.top_k,
        rerank: req.rerank,
        recency_bias: req.recency_bias,
        ...(req.max_chunks_per_document !== undefined
          ? { max_chunks_per_document: req.max_chunks_per_document }
          : {}),
        self_check: req.self_check,
        corrective: req.corrective,
        web_fallback_used: webFallbackUsed,
        result_count: resultCount,
        empty_retrieval: resultCount === 0,
        latency_ms: Date.now() - analytics.startedAt,
        confidence,
        // v7 M0 — router decision parity with /v1/answers (absent when off / caller explicit).
        ...(analytics.routerClass !== undefined ? { query_router_class: analytics.routerClass } : {}),
        // v7 M0/M5 — the fallback is VISIBLE + carries a reason (parity with /v1/answers). Priority:
        // a RETRIEVER fallback (M5 — graph/global→vector observed in the stream) reports its reason;
        // else the M0 classifier-error fallback reports `classifier_error`. Either fires one flag.
        ...(retrieverFallback !== undefined
          ? { query_router_fallback: true, query_router_fallback_reason: retrieverFallback.reason }
          : analytics.routerFallback === true
            ? { query_router_fallback: true, query_router_fallback_reason: 'classifier_error' }
            : {}),
      });
    }
  }
}

export function registerAnswersStreamRoute(app: OpenAPIHono, deps: AnswersRoutesDeps): void {
  const { pipeline } = deps;

  app.post('/v1/answers/stream', requireScopeOnPrincipal('rag:read'), async (c) => {
    // --- pre-stream validation: deterministic errors as normal JSON (ADR D3) ---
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
    const req = parsed.data;

    if (req.question.trim().length === 0) {
      return jsonErr(c, 400, { error: 'empty_question' });
    }

    // ROADMAP-v7 M0 — query router parity with /v1/answers: when enabled AND the caller OMITTED
    // `strategy`, auto-select one (global_sensemaking → 'global'); explicit wins; error fails soft.
    const callerOmittedStrategy = (body as { strategy?: unknown }).strategy === undefined;
    const routerDecision = await routeStrategy(deps.queryClassifier, callerOmittedStrategy, req.question);
    const effectiveStrategy = routerDecision.strategy ?? req.strategy;

    const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, { error: 'collection_not_found', id: req.collection_id });
    }

    // --- open SSE: status + headers commit here; failures become event:error ---
    const startedAt = Date.now(); // M5: in-handler latency
    const workspaceId = getPrincipal(c).workspaceId;
    c.header('X-Accel-Buffering', 'no');
    // v7 M5 — router-decision trace parity with /v1/answers. The SSE body is a lib-shaped
    // frame stream (no place for a JSON `router` block without changing AnswerDelta), so the
    // privacy-clean trace is surfaced as an `X-Router-Trace` response header — present ONLY
    // when the router ran (off / explicit strategy → header ABSENT → byte-identical, ADR-M5-5).
    // The RETRIEVER fallback is not observable here (retrieval runs inside pipeline.answerStream),
    // so the trace reflects the router class + the M0 classifier-error fallback only.
    const routerTrace = buildRouterTrace(routerDecision, effectiveStrategy ?? req.strategy, undefined);
    if (routerTrace !== undefined) c.header('X-Router-Trace', JSON.stringify(routerTrace));
    return streamSSE(c, (stream) =>
      pumpAnswerStream(
        stream,
        pipeline,
        {
          question: req.question,
          top_k: req.top_k,
          collection_id: req.collection_id,
          // M23 — forward the validated strategy into the pump request.
          // v7 M0 — the ROUTER-selected strategy (effectiveStrategy), not the raw request one.
          ...(effectiveStrategy !== undefined ? { strategy: effectiveStrategy } : {}),
          rerank: req.rerank,
          ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
          // M10 (/review W-HIGH-1) — forward the activated knobs to the pump.
          recency_bias: req.recency_bias,
          ...(req.max_chunks_per_document !== undefined
            ? { max_chunks_per_document: req.max_chunks_per_document }
            : {}),
          self_check: req.self_check,
          corrective: req.corrective,
          corrective_web_fallback: req.corrective_web_fallback,
        },
        {
          sink: deps.analyticsSink,
          workspaceId,
          startedAt,
          ...(routerDecision.routerClass !== undefined ? { routerClass: routerDecision.routerClass } : {}),
          ...(routerDecision.fallback === true ? { routerFallback: true } : {}),
          // v7 M5 — the retriever-fallback log line writes through the injected logger.
          ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
        },
      ),
    );
  });
}
