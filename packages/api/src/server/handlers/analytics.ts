/**
 * GET /v1/analytics — M5 privacy-first RAG query analytics (read).
 *
 * Read-scoped (`requireScopeOnPrincipal('rag:read')`, like theo-memory's
 * `memory:read`-gated dashboard metrics — M17) and workspace-scoped
 * (`getPrincipal(c).workspaceId`). Analytics aggregates the CALLER's OWN workspace
 * `query_events` (`workspace_id==tenant_id`), so it is a read, not a management op —
 * a minted per-tenant dashboard key (role=member, scope rag:read) reaches it, while
 * `/v1/members` + `/v1/api_keys` (genuine management surfaces) stay admin-gated.
 * Computes LIVE windowed
 * aggregates from `query_events` (no rollup table — blueprint ADR D3): volume,
 * empty-retrieval rate, p50/p95 latency, and confidence distribution. Returns
 * zeros (never nulls) for an empty window (EC-3). `?since=` is validated at the
 * boundary — a malformed value returns 422 invalid_request (EC-1), never a
 * silent wrong window.
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { AnalyticsSink } from '../store/analytics-sink.js';

const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const summarySchema = oz
  .object({
    window: oz.object({ since: oz.string() }),
    totals: oz.object({
      retrievals: oz.number(),
      answers: oz.number(),
      empty_retrieval_rate: oz.number(),
    }),
    latency: oz.object({ p50_ms: oz.number(), p95_ms: oz.number() }),
    confidence: oz.object({ high: oz.number(), medium: oz.number(), low: oz.number() }),
    // ROADMAP-v7 M5 — router dashboard counters (privacy-clean, low-cardinality labels).
    router: oz
      .object({
        class_volume: oz.record(oz.number()).openapi({ description: 'Per-class routing volume — count of auto-selected events per query class (local_fact | global_sensemaking | multi_hop). Classes with zero volume are omitted.' }),
        fallback_rate: oz.number().openapi({ description: 'Router fallback rate (0..1): events where any router fallback fired (classifier error OR retriever graph/global→vector) divided by total events. Safe ratio (0 on an empty window).' }),
        auto_global_success_rate: oz.number().openapi({ description: 'Auto-selected-global success rate (0..1): auto-selected global_sensemaking events that did NOT fall back divided by total auto-selected global events. Safe ratio (0 when there are none).' }),
      })
      .openapi({ description: 'ROADMAP-v7 M5 router dashboard counters.' }),
    // ROADMAP-v8 M7 — per-collection scale observability (present ONLY when `?collection_id=` is passed).
    scale: oz
      .object({
        collection_id: oz.string(),
        corpus: oz.object({ documents: oz.number(), chunks: oz.number(), size_bytes: oz.number() }),
        communities: oz.object({ total: oz.number(), max_level: oz.number(), per_level: oz.record(oz.number()) }),
        extraction: oz.object({ tokens: oz.number() }).openapi({ description: 'LLM extraction token cost persisted per collection (SUM of graph extraction-cache tokens).' }),
      })
      .optional()
      .openapi({ description: 'ROADMAP-v8 M7 per-collection scale observability: corpus size, community count/level, extraction token cost. Present only when the request carries `?collection_id=`.' }),
    // Issue #86 — per-tier (fast/hi_res) ingest metering (present ONLY when `?ingest=true`).
    ingest: oz
      .object({
        window: oz.object({ since: oz.string() }),
        by_tier: oz.record(
          oz.object({
            count: oz.number(),
            avg_latency_ms: oz.number(),
            avg_chunk_count: oz.number(),
            total_chunks: oz.number(),
          }),
        ).openapi({ description: 'Per ingest tier (fast | hi_res): document count, avg ingest latency (ms), avg + total chunk count. Tiers with zero volume are omitted.' }),
        total_documents: oz.number(),
      })
      .optional()
      .openapi({ description: 'Issue #86 per-tier ingest metering (fast-vs-hi_res cost/latency tradeoff). Present only when the request carries `?ingest=true`.' }),
  })
  .openapi('AnalyticsSummary');

const orErr = oz.object({ error: oz.string() }).passthrough();

export const analyticsRouteDefs = [
  createRoute({
    method: 'get',
    path: '/v1/analytics',
    security: [{ bearerAuth: [] }],
    tags: ['analytics'],
    request: {
      query: oz.object({
        since: oz
          .string()
          .datetime()
          .optional()
          .openapi({ description: 'ISO-8601 window start. Defaults to now − 7 days. Aggregates are computed live over [since, now]. Privacy: query_events stores NO raw query text.' }),
        collection_id: oz
          .string()
          .optional()
          .openapi({ description: 'ROADMAP-v8 M7 — when present, the response includes a per-collection `scale` section (corpus size, community count/level, extraction token cost). Workspace-scoped.' }),
        ingest: oz
          .string()
          .optional()
          .openapi({ description: 'Issue #86 — when `true`, the response includes a per-tier `ingest` metering section (fast-vs-hi_res document count, avg latency, chunk counts) over the same window. Workspace-scoped.' }),
      }),
    },
    responses: {
      200: { description: 'Live aggregate analytics for the caller workspace.', content: { 'application/json': { schema: summarySchema } } },
      403: { description: 'INSUFFICIENT_SCOPE (rag:read required)', content: { 'application/json': { schema: orErr } } },
      422: { description: 'invalid_request — malformed `since`', content: { 'application/json': { schema: orErr } } },
    },
  }),
];

export interface AnalyticsRoutesDeps {
  readonly analyticsSink: AnalyticsSink;
}

export function registerAnalyticsRoutes(app: OpenAPIHono, deps: AnalyticsRoutesDeps): void {
  for (const def of analyticsRouteDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/analytics', requireScopeOnPrincipal('rag:read'), async (c) => {
    const sinceParam = c.req.query('since');
    let since: Date;
    if (sinceParam === undefined) {
      since = new Date(Date.now() - DEFAULT_WINDOW_MS);
    } else if (Number.isNaN(Date.parse(sinceParam))) {
      // EC-1: never default-on-invalid — a malformed window is a 422, not a silent empty result.
      return jsonErr(c, 422, { error: 'invalid_request', detail: 'since must be an ISO-8601 datetime', path: 'since' });
    } else {
      since = new Date(sinceParam);
    }

    const workspaceId = getPrincipal(c).workspaceId;
    const summary = await deps.analyticsSink.aggregate(workspaceId, since);

    // Additive, opt-in sections. Without their gating params the response is
    // byte-identical to the base summary (backward-compatible).
    const extra: Record<string, unknown> = {};
    // ROADMAP-v8 M7 — per-collection scale ONLY when the caller scoped a collection.
    const collectionId = c.req.query('collection_id');
    if (collectionId !== undefined && collectionId !== '') {
      extra['scale'] = await deps.analyticsSink.aggregateScale(workspaceId, collectionId);
    }
    // Issue #86 — per-tier ingest metering ONLY when `?ingest=true`.
    const ingestParam = c.req.query('ingest');
    if (ingestParam === 'true' || ingestParam === '1') {
      extra['ingest'] = await deps.analyticsSink.aggregateIngest(workspaceId, since);
    }
    return c.json(Object.keys(extra).length > 0 ? { ...summary, ...extra } : summary);
  });
}
