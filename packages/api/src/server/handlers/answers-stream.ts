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
import { streamSSE } from 'hono/streaming';
import type { Answer, PreviousTurn } from 'looprag-contract/answer';
import type { RetrievalStrategy } from 'looprag-contract/retrieval';
import { EmbedderError } from 'looprag-core/embedders';
import { LlmProviderError } from 'looprag-core/llm-providers';
import { PipelineError } from 'looprag-core/pipeline';
import type { Pipeline } from 'looprag-core/pipeline';
import { RerankerError } from 'looprag-core/rerankers';
import { RetrieverError } from 'looprag-core/retrievers';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { isInfraRetrieverError } from '../shared/handler-errors.js';
import type { Logger } from '../shared/logger.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';

import { prepareAnswer } from './_internal/answer-request.js';
import { furtherStrategy } from './_internal/further-strategy.js';
import { keepQuestion } from './_internal/keep-question.js';
import { answerScopeFields, type AnswersRoutesDeps } from './answers.js';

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
  /** One collection, or several. */
  readonly collection: string | string[];
  readonly previous_turns?: readonly PreviousTurn[];
  /** Retriever selection threaded to answerStream → queryImpl, resolved before the
   * first SSE token. v9-M2 (ADR 0009): 'graph' / 'global' removed. */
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
              ...answerScopeFields,
              strategy: oz.enum(['vector', 'keyword', 'hybrid']).optional().openapi({ description: "Retriever selection on the streamed ask path (vector/keyword/hybrid). Default vector. 'graph' and 'global' were REMOVED in v9-M2 (ADR 0009); sending either returns 422 before the first SSE token." }),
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
          'SSE stream (text/event-stream). The `done` frame has `outcome`: `answered`, or `no_evidence` when ' +
          'the documents have no answer to the question. The text then says so in the language of the ' +
          'question, and `retrieved_chunks` has the closest passages, if any. Frames: `event: delta` (0+, incremental text) → ' +
          '`event: citations` (1) → `event: done` (1, success terminator). A failure AFTER the ' +
          'stream opens is sent as `event: error` (the HTTP status is already 200, so infra failures ' +
          'are NOT returned as a 5xx for this route) — clients MUST treat a stream that ends without ' +
          '`event: done` as a failure. When `rerank=true`, retrieved chunks are reordered by the ' +
          'configured reranker (`rerank_score` populated in the `citations` event) before answer ' +
          'synthesis — the deployment-default reranker is a passthrough stub (identity order); a real ' +
          'cross-encoder reorders only when the server runs with `LOOPRAG_RERANKER=local`. The ' +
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
  /** r4-api-observability — structured logger (absent → no log). */
  readonly logger?: Logger | undefined;
  /** Keeps the question of a finished answer, before `done` goes out. */
  readonly describeCitations?: (citations: Answer['citations']) => Promise<Answer['citations']>;
  readonly keep?: (answer: Pick<Answer, 'id' | 'answer' | 'outcome' | 'citations' | 'searched_question'>) => Promise<void>;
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
  let text = '';
  let citations: Answer['citations'] = [];
  try {
    for await (const delta of pipeline.answerStream(req.question, {
      top_k: req.top_k,
      // Forward the selected retriever; the dispatcher resolves it before the
      // first token is yielded (D3).
      ...(req.strategy !== undefined ? { strategy: req.strategy } : {}),
      ...furtherStrategy(req),
      collection: req.collection,
      previous_turns: req.previous_turns ?? [],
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
    })) {
      if (delta.type === 'delta') text += delta.text;
      else if (delta.type === 'citations') {
        citations = delta.citations;
        resultCount = delta.retrieved_chunks.length;
        // M3 runtime metric: web fallback fired iff a cited chunk is web-sourced.
        webFallbackUsed = delta.retrieved_chunks.some((ch) => ch.metadata?.['source'] === 'web');
      } else {
        confidence = delta.confidence;
        await analytics?.keep?.({ ...delta, answer: text, citations });
      }
      if (stream.aborted) break; // EC-1: never write after client disconnect
      const described =
        delta.type === 'citations' ? { citations: (await analytics?.describeCitations?.(delta.citations)) ?? delta.citations } : {};
      const collections = delta.type === 'done' ? { collection_ids: [req.collection].flat() } : {};
      await stream.writeSSE({ event: delta.type, data: JSON.stringify({ ...delta, ...collections, ...described }) });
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
        ...(typeof req.collection === 'string' ? { collection_id: req.collection } : {}),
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
      });
    }
  }
}

export function registerAnswersStreamRoute(app: OpenAPIHono, deps: AnswersRoutesDeps): void {
  const { pipeline } = deps;

  app.post('/v1/answers/stream', requireScopeOnPrincipal('rag:read'), async (c) => {
    // --- pre-stream validation: deterministic errors as normal JSON (ADR D3) ---
    const prepared = await prepareAnswer(c, deps);
    if (prepared instanceof Response) return prepared;
    const { req, searched } = prepared;

    // --- open SSE: status + headers commit here; failures become event:error ---
    const startedAt = Date.now(); // M5: in-handler latency
    const { workspaceId } = getPrincipal(c);
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, (stream) =>
      pumpAnswerStream(
        stream,
        pipeline,
        {
          question: req.question,
          top_k: req.top_k,
          collection: searched.collection,
          previous_turns: req.previous_turns,
          // Forward the validated strategy into the pump request. v9-M2 (ADR D7):
          // the router is removed, so the request's own strategy is the effective one.
          ...(req.strategy !== undefined ? { strategy: req.strategy } : {}),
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
          ...(deps.describeCitations === undefined ? {} : { describeCitations: deps.describeCitations.bind(undefined, workspaceId) }),
          keep: (answer) => keepQuestion(deps, c, searched.ids, req.question, answer),
          ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
        },
      ),
    );
  });
}
