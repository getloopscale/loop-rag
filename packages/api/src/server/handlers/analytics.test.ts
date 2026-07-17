/**
 * M17 (dashboard-rag-bff) — GET /v1/analytics is gated by `rag:read` (aligned with
 * theo-memory's `memory:read`-gated metrics), NOT admin role. A minted per-tenant
 * dashboard key (role=member, scope rag:read) MUST reach it; /v1/members + /v1/api_keys
 * stay admin-only (unchanged).
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import type { AnalyticsSink, AnalyticsSummary } from '../store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../store/analytics-sink.js';
import { registerAnalyticsRoutes } from './analytics.js';

const ZERO_SUMMARY: AnalyticsSummary = {
  window: { since: '2026-07-01T00:00:00.000Z' },
  totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
  latency: { p50_ms: 0, p95_ms: 0 },
  confidence: { high: 0, medium: 0, low: 0 },
  router: { class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 },
};

/** A sink that records the workspaceId it was aggregated for (workspace-scope proof). */
function stubSink(): { sink: AnalyticsSink; seenWorkspace: string | undefined } {
  const state: { seenWorkspace: string | undefined } = { seenWorkspace: undefined };
  const sink: AnalyticsSink = {
    record: (): Promise<void> => Promise.resolve(),
    aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
    recordIngest: () => Promise.resolve(),
    aggregateIngest: (_ws: string, since: Date) => Promise.resolve(emptyIngestMetering(since)),
    aggregate: (workspaceId: string): Promise<AnalyticsSummary> => {
      state.seenWorkspace = workspaceId;
      return Promise.resolve(ZERO_SUMMARY);
    },
  };
  return {
    sink,
    get seenWorkspace() {
      return state.seenWorkspace;
    },
  };
}

/** Build an app that injects `principal`, then mounts the analytics route. */
function appWithPrincipal(principal: Principal, sink: AnalyticsSink): OpenAPIHono<{ Variables: { principal: Principal } }> {
  const app = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  // registerAnalyticsRoutes types its param as the default OpenAPIHono env; our app
  // narrows Variables to inject the principal — safe to register against it.
  registerAnalyticsRoutes(app as unknown as OpenAPIHono, { analyticsSink: sink });
  return app;
}

describe('GET /v1/analytics — rag:read gate (M17)', () => {
  it('a member Principal with rag:read reaches analytics (was 403 under admin-role)', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWithPrincipal(principal, s.sink);

    const res = await app.request('/v1/analytics');

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary;
    expect(body.totals.retrievals).toBe(0);
  });

  it('aggregates for the caller workspace only (workspace-scoped read)', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws-caller', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWithPrincipal(principal, s.sink);

    await app.request('/v1/analytics');

    expect(s.seenWorkspace).toBe('ws-caller');
  });

  it('a Principal WITHOUT rag:read is 403 (insufficient scope)', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };
    const app = appWithPrincipal(principal, s.sink);

    const res = await app.request('/v1/analytics');

    expect(res.status).toBe(403);
  });

  it('a malformed ?since is still 422 (boundary validation unchanged)', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWithPrincipal(principal, s.sink);

    const res = await app.request('/v1/analytics?since=not-a-date');

    expect(res.status).toBe(422);
  });

  // ROADMAP-v8 M7 — per-collection scale observability section.
  it('test_analytics_includes_scale_when_collection_id', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWithPrincipal(principal, s.sink);

    const res = await app.request('/v1/analytics?collection_id=col_test');

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary & { scale?: { collection_id: string } };
    expect(body.scale).toBeDefined();
    expect(body.scale?.collection_id).toBe('col_test');
  });

  it('test_analytics_omits_scale_without_collection_id', async () => {
    const s = stubSink();
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    const app = appWithPrincipal(principal, s.sink);

    const res = await app.request('/v1/analytics');

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary & { scale?: unknown };
    expect(body.scale).toBeUndefined(); // backward-compatible: no collection_id → no scale section
  });
});
