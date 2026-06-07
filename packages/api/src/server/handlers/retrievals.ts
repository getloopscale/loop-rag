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
import { EmbedderError } from '@usetheo/rag/embedders';
import type { Retriever } from '@usetheo/rag/retrievers';
import { RetrieverError } from '@usetheo/rag/retrievers';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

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

/**
 * F-api-4 absorption: distinguish RetrieverError variants by message
 * content. Infra-fault messages (raised when the deployed embedder dim
 * disagrees with schema width, or when a DB row violates the public
 * `ScoredChunk` contract) are operator-fixable → 503 + Retry-After so
 * the caller can retry after a deploy/migration. Everything else is
 * client-shaped (bad filter / depth) → 422.
 */
function isInfraRetrieverError(err: RetrieverError): boolean {
  const m = err.message;
  return (
    m.includes('dimensions do not match') ||
    m.includes('ScoredChunkSchema validation')
  );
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

    // 404 collection_id existence check
    const collection = await deps.collectionsRepo.get(req.collection_id);
    if (collection === undefined) {
      return jsonErr(c, 404, {
        error: 'collection_not_found',
        id: req.collection_id,
      });
    }

    try {
      // D4 — delegate to lib's Retriever.retrieve (text-shaped); embedder
      // is internal to the retriever per R1.4 contract. Map HTTP body
      // `collection_id` → lib's `collection` field.
      const scored = await retriever.retrieve({
        query: req.query,
        top_k: req.top_k,
        strategy: 'vector',
        rerank: false,
        recency_bias: false,
        collection: req.collection_id,
        ...(req.filter !== undefined ? { filter: req.filter } : {}),
      });
      // RetrievalResponseSchema shape: { trace_id, results }
      return c.json({ trace_id: `trc_${createId()}`, results: scored });
    } catch (err) {
      // F-xval-3 absorption — EC-3: embedder failure (OpenAI 429/5xx,
      // network timeout, auth) → 503 + Retry-After. EmbedderError escapes
      // the retriever directly (vector-retriever does NOT wrap the embed()
      // call); handler is the right boundary to map it.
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
      throw err;
    }
  });
}
