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
import type { Pipeline } from 'looprag/pipeline';
import { z } from 'zod';

import { getPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import { type AnalyticsSink, recordAnalyticsSafe } from '../store/analytics-sink.js';
import type { CollectionsRepository } from '../store/collections-store.js';

import { mapDomainErrorToResponse } from './_internal/helpers.js';


// Exported for reuse by the streaming sibling handler (answers-stream.ts) so
// both endpoints validate request bodies identically (DRY).
export const AnswerRequestSchema = z
  .object({
    question: z.string().max(8192),
    collection_id: z.string().min(1),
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
  })
  .strict();

type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

export interface AnswersRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly pipeline: Pipeline;
  /** M5 rag-analytics: fail-soft event sink. When absent, no analytics recorded. */
  readonly analyticsSink?: AnalyticsSink;
}

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route def.
// Exported + registered UNCONDITIONALLY in app.ts so the public spec documents
// /v1/answers even when the pipeline is not configured at runtime (the live
// handler below is mounted conditionally; the contract is not).
const oaErr = oz.object({ error: oz.string() }).passthrough();
export const answersRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/answers', security: [{ bearerAuth: [] }], tags: ['answers'],
    request: { body: { content: { 'application/json': { schema: oz.object({ question: oz.string(), collection_id: oz.string(), top_k: oz.number().optional(), rerank: oz.boolean().optional(), rerank_top_n: oz.number().optional(), self_check: oz.boolean().optional(), corrective: oz.boolean().optional() }) } } } },
    responses: {
      200: { description: 'RAG answer. When `rerank=true`, retrieved chunks are reordered by the configured reranker (`rerank_score` populated) before answer synthesis; the chunk `score` field remains the pre-rerank retrieval score. NOTE: the deployment-default reranker is a passthrough stub (identity order — sets `rerank_score = score`); a real cross-encoder reorders only when the server is started with `LOOPKNOWLEDGE_RERANKER=local`. When `self_check=true`, the response `confidence` field is populated (`high` = grounded on first try, `medium` = grounded after one corrective regeneration, `low` = still ungrounded); a grader failure leaves `confidence` absent (fail-soft). When `corrective=true` (CRAG), an irrelevant retrieval triggers one query-rewrite + re-retrieve before answer synthesis (fail-soft: keeps the original chunks if the rewrite finds nothing).', content: { 'application/json': { schema: oz.object({}).passthrough() } } },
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
  app.post('/v1/answers', async (c) => {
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

    const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, {
        error: 'collection_not_found',
        id: req.collection_id,
      });
    }

    try {
      const answer = await pipeline.answer(req.question, {
        top_k: req.top_k,
        collection: req.collection_id,
        rerank: req.rerank,
        ...(req.rerank_top_n !== undefined ? { rerank_top_n: req.rerank_top_n } : {}),
        self_check: req.self_check,
        corrective: req.corrective,
      });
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
        self_check: req.self_check,
        corrective: req.corrective,
        result_count: resultCount,
        empty_retrieval: resultCount === 0,
        latency_ms: Date.now() - startedAt,
        confidence: answer.confidence,
        prompt_tokens: answer.usage?.prompt_tokens,
        completion_tokens: answer.usage?.completion_tokens,
        total_tokens: answer.usage?.total_tokens,
      });
      return c.json(answer);
    } catch (err) {
      const mapped = mapDomainErrorToResponse(c, err);
      if (mapped !== undefined) return mapped;
      throw err;
    }
  });
}
