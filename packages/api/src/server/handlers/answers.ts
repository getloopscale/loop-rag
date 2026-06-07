/**
 * POST /v1/answers — full-RAG MVP (R4.1.5) — STUB (T2.1).
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2
 * (SHA 5eb54183b03328adfff0c43596c8460796f36d516fe8afbb12b6146aebd0226c)
 *
 * **This file is a STUB**. T2.1 ships only the route registration that
 * returns 501 unconditionally so the 11 contract tests can be authored
 * RED. T3.1 rewrites this file with the real handler (~140 LoC target)
 * that delegates to `pipeline.answer` via `createAnswerPipeline`,
 * mirroring rc.13 retrievals patterns end-to-end.
 *
 * Inviolable rules tracked for T3.1 (per plan ADRs D1-D7 + EC-1):
 *   - D1: single Zod object body (NOT R2R multi-Body)
 *   - D2: ZERO RAG orchestration in api (Rule 9 — reuse pipeline.answer)
 *   - D3: error classification — LlmProviderError → 503 + Retry-After;
 *         EmbedderError → 503; RetrieverError (rc.13 classifier);
 *         PipelineError → 422
 *   - D4: reuse lib AnswerSchema + CitationSchema (no parallel typing)
 *   - D5: integration test = stub LlmProvider + real pgvector
 *   - D6: selectLlmProvider extracted to _internal/ (T4.1)
 *   - D7: worker does NOT consume LlmProvider (YAGNI)
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Pipeline } from '@usetheo/rag/pipeline';

import type { CollectionsRepository } from '../store/collections-store.js';

export interface AnswersRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly pipeline: Pipeline;
}

export function registerAnswersRoutes(
  app: OpenAPIHono,
  deps: AnswersRoutesDeps,
): void {
  // T2.1 stub — `deps` (collectionsRepo + pipeline) will be used by T3.1's
  // real handler. Reference here so eslint no-unused-vars passes without
  // a disable comment.
  void deps;
  app.post('/v1/answers', (c) => {
    return c.json(
      {
        error: 'not_implemented',
        detail: 'T2.1 stub — real handler ships in T3.1',
      },
      501,
    );
  });
}
