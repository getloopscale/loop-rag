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
 *   { query, strategy: 'vector', top_k?, filter?, collection_id }
 *
 * Status codes:
 *   200 — success → { trace_id, results: ScoredChunk[] }
 *   400 — empty/whitespace query | invalid_json
 *   404 — collection_not_found
 *   422 — invalid_collection_id | invalid_request | unsupported_operator
 *   501 — strategy_not_implemented (keyword/hybrid until R2.1)
 *   503 — embedder_unavailable | retrieval_infra_error (with Retry-After)
 *
 * Reuses R1.4 Retriever interface (text-shaped retrieve) — embedder is
 * constructed inside the retriever via createVectorRetriever DI. NO SQL
 * reimpl (D4); NO duplicate embedder call in handler.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import { createId } from '@paralleldrive/cuid2';
import {
  MetadataFilterSchema,
  RetrievalStrategySchema,
} from '@usetheo/rag/contract/retrieval';
import type { Retriever } from '@usetheo/rag/retrievers';
import { z } from 'zod';

import { jsonErr } from '../_internal/handler-errors.js';
import { getPrincipal } from '../auth/middleware.js';
import { mapDomainErrorToResponse } from './_internal/helpers.js';
import type { CollectionsRepository } from '../store/collections-store.js';

/**
 * D3 — 7-operator MVP allow-list. `MetadataFilterSchema` at the lib level
 * recognizes the full Mongo-style surface (10 ops including `$ne`, `$nin`,
 * `$or`) AND validates value shapes. We narrow the operator surface here
 * to the slice's contractual subset; ops outside the set return 422
 * `unsupported_operator`. Future R2.1 keyword/hybrid extends this list
 * explicitly (EC-10 accepted-risk).
 */
const ALLOWED_OPERATORS = new Set<string>([
  '$eq',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$and',
]);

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
const RetrievalRequestSchema = z
  .object({
    query: z.string().max(8192),
    strategy: RetrievalStrategySchema.default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    filter: MetadataFilterSchema.optional(),
    collection_id: z.string().min(1),
  })
  .strict();

type RetrievalRequest = z.infer<typeof RetrievalRequestSchema>;

export interface RetrievalsRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly retriever: Retriever;
}

/**
 * Walk filter recursively rejecting operators outside the 7-op allow-list.
 * Lib's `MetadataFilterSchema` already accepted the input as well-formed —
 * here we only narrow surface, not validate shape. Returns the first
 * offending operator OR null when clean.
 */
function findUnsupportedOperator(filter: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(filter)) {
    if (k.startsWith('$')) {
      if (!ALLOWED_OPERATORS.has(k)) return k;
      if (Array.isArray(v)) {
        for (const child of v) {
          if (child !== null && typeof child === 'object') {
            const inner = findUnsupportedOperator(child as Record<string, unknown>);
            if (inner !== null) return inner;
          }
        }
      }
    } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const inner = findUnsupportedOperator(v as Record<string, unknown>);
      if (inner !== null) return inner;
    }
  }
  return null;
}

export function registerRetrievalsRoutes(
  app: OpenAPIHono,
  deps: RetrievalsRoutesDeps,
): void {
  const { retriever } = deps;

  app.post('/v1/retrievals', async (c) => {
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

    // D1 — strategy gate: keyword/hybrid return 501 until R2.1 ships
    if (req.strategy !== 'vector') {
      return jsonErr(c, 501, {
        error: 'strategy_not_implemented',
        strategy: req.strategy,
        available: ['vector'],
      });
    }

    // D3 — narrow lib's 10-op surface to slice's 7-op MVP allow-list.
    // (Value shapes already validated by MetadataFilterSchema at parse.)
    if (req.filter !== undefined) {
      const bad = findUnsupportedOperator(req.filter);
      if (bad !== null) {
        return jsonErr(c, 422, { error: 'unsupported_operator', operator: bad });
      }
    }

    // 404 collection_id existence check (scoped to the caller's workspace)
    const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, {
        error: 'collection_not_found',
        id: req.collection_id,
      });
    }

    try {
      const scored = await retriever.retrieve({
        query: req.query,
        top_k: req.top_k,
        strategy: 'vector',
        rerank: false,
        recency_bias: false,
        collection: req.collection_id,
        ...(req.filter !== undefined ? { filter: req.filter } : {}),
      });
      return c.json({ trace_id: `trc_${createId()}`, results: scored });
    } catch (err) {
      const mapped = mapDomainErrorToResponse(c, err);
      if (mapped !== undefined) return mapped;
      throw err;
    }
  });
}
