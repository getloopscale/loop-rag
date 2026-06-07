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
import type { OpenAPIHono } from '@hono/zod-openapi';
import { EmbedderError } from '@usetheo/rag/embedders';
import { LlmProviderError } from '@usetheo/rag/llm-providers';
import type { Pipeline } from '@usetheo/rag/pipeline';
import { PipelineError } from '@usetheo/rag/pipeline';
import { RetrieverError } from '@usetheo/rag/retrievers';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

import type { CollectionsRepository } from '../store/collections-store.js';

const AnswerRequestSchema = z
  .object({
    question: z.string().max(8192),
    collection_id: z.string().min(1),
    top_k: z.number().int().min(1).max(50).default(5),
  })
  .strict();

type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

export interface AnswersRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly pipeline: Pipeline;
}

function jsonErr(
  c: Context,
  status: ContentfulStatusCode,
  body: object,
  headers?: Record<string, string>,
) {
  const res = c.json(body, status);
  if (headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  }
  return res;
}

function isInfraRetrieverError(err: RetrieverError): boolean {
  const m = err.message;
  return (
    m.includes('dimensions do not match') ||
    m.includes('ScoredChunkSchema validation')
  );
}

export function registerAnswersRoutes(
  app: OpenAPIHono,
  deps: AnswersRoutesDeps,
): void {
  const { pipeline } = deps;

  app.post('/v1/answers', async (c) => {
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

    const collection = await deps.collectionsRepo.get(req.collection_id);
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
      });
      return c.json(answer);
    } catch (err) {
      if (err instanceof LlmProviderError) {
        return jsonErr(
          c,
          503,
          { error: 'llm_unavailable', detail: err.message },
          { 'Retry-After': '5' },
        );
      }
      if (err instanceof EmbedderError) {
        return jsonErr(
          c,
          503,
          { error: 'embedder_unavailable', detail: err.message },
          { 'Retry-After': '5' },
        );
      }
      if (err instanceof RetrieverError) {
        if (isInfraRetrieverError(err)) {
          return jsonErr(
            c,
            503,
            { error: 'retrieval_infra_error', detail: err.message },
            { 'Retry-After': '5' },
          );
        }
        return jsonErr(c, 422, {
          error: 'retrieval_failed',
          detail: err.message,
        });
      }
      if (err instanceof PipelineError) {
        return jsonErr(c, 422, {
          error: 'answer_failed',
          detail: err.message,
        });
      }
      throw err;
    }
  });
}
