/**
 * POST /v1/retrievals — vector retrieval MVP (R4.1.4).
 *
 * Plan: knowledge-base/plans/r4-api-retrievals-plan.md v1.0
 * Blueprint D1-D7 + EC-1..EC-5 absorbed.
 *
 * Body shape (D1 — flat, NOT nested search_settings):
 *   { query, strategy: 'vector', top_k?, filter?, collection_id }
 *
 * Status codes:
 *   200 — success → { results: ScoredChunk[] }
 *   400 — empty/whitespace query
 *   404 — collection_not_found
 *   422 — invalid_collection_id | unsupported_operator
 *   501 — strategy_not_implemented (keyword/hybrid until R2.1)
 *
 * Reuses R1.4 Retriever interface (text-shaped retrieve) — embedder
 * is constructed inside the retriever via createVectorRetriever DI.
 * NO SQL reimpl (D4); NO duplicate embedder call in handler.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MetadataFilter } from '@usetheo/rag/contract/retrieval';
import type { Retriever } from '@usetheo/rag/retrievers';
import { RetrieverError } from '@usetheo/rag/retrievers';
import type { Context } from 'hono';
import { z } from 'zod';


import type { CollectionsRepository } from '../store/collections-store.js';

/**
 * D3 — 7-operator MVP allow-list. Operators outside this set return
 * 422 `unsupported_operator`. Future R2.1 keyword/hybrid extend the
 * allow-list explicitly (EC-10 accepted-risk).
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
 * D2 — top_k default=5, ceiling=50. ROADMAP gate expects 5 items.
 * EC-4 — collection_id .min(1) rejects empty string at boundary.
 */
const RetrievalRequestSchema = z
  .object({
    query: z.string(),
    strategy: z.enum(['vector', 'keyword', 'hybrid']).default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    filter: z.record(z.string(), z.unknown()).optional(),
    collection_id: z.string().min(1),
  })
  .strict();

type RetrievalRequest = z.infer<typeof RetrievalRequestSchema>;

export interface RetrievalsRoutesDeps {
  readonly collectionsRepo: CollectionsRepository;
  readonly retriever: Retriever;
}

function jsonErr(c: Context, status: 400 | 404 | 422 | 501, body: object) {
  return c.json(body, status as 400);
}

/**
 * Walk filter recursively rejecting operators outside the 7-op allow-list.
 * Returns the first offending operator OR null when clean.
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
      } else if (v !== null && typeof v === 'object') {
        const inner = findUnsupportedOperator(v as Record<string, unknown>);
        if (inner !== null) return inner;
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

    // D3 — filter operator allow-list check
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
        ...(req.filter !== undefined ? { filter: req.filter as MetadataFilter } : {}),
      });
      return c.json({ results: scored });
    } catch (err) {
      if (err instanceof RetrieverError) {
        return jsonErr(c, 422, {
          error: 'retrieval_failed',
          detail: err.message,
        });
      }
      throw err;
    }
  });
}
