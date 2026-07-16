/**
 * GET /v1/analytics — M5 read endpoint contract (T4.1).
 * rag:read-gated (M17 — member with rag:read → 200); returns live aggregates; empty window → zeros;
 * malformed ?since= → 422 (EC-1); workspace-scoped (aggregate called with the
 * caller's workspace).
 */
import { describe, expect, it, vi } from 'vitest';

import type { AuthVerifier, Principal, WorkspaceRole } from '../../src/server/auth/auth-verifier.js';
import { createApp } from '../../src/server/app.js';
import type { AnalyticsSink, AnalyticsSummary, IngestMetering } from '../../src/server/store/analytics-sink.js';
import { emptyIngestMetering, emptyScaleObservability } from '../../src/server/store/analytics-sink.js';

const WS = 'ws_acme';
const KEYS: Record<WorkspaceRole, string> = { owner: 'k-owner', admin: 'k-admin', member: 'k-member' };

const roleVerifier: AuthVerifier = {
  resolvePrincipal(token: string): Promise<Principal | null> {
    const entry = (Object.entries(KEYS) as [WorkspaceRole, string][]).find(([, k]) => k === token);
    return Promise.resolve(entry === undefined ? null : { workspaceId: WS, userId: `u_${entry[0]}`, role: entry[0], scopes: ['rag:read', 'rag:write', 'rag:delete'] });
  },
  verify(token: string): Promise<boolean> {
    return Promise.resolve(Object.values(KEYS).includes(token));
  },
};

function bearer(role: WorkspaceRole): Record<string, string> {
  return { Authorization: `Bearer ${KEYS[role]}` };
}

function makeSink(summary: AnalyticsSummary): { sink: AnalyticsSink; calls: { ws: string; since: Date }[] } {
  const calls: { ws: string; since: Date }[] = [];
  const sink: AnalyticsSink = {
    record: vi.fn(() => Promise.resolve()),
    aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
    recordIngest: () => Promise.resolve(),
    aggregateIngest: (_ws: string, since: Date) => Promise.resolve(emptyIngestMetering(since)),
    aggregate: vi.fn((ws: string, since: Date) => {
      calls.push({ ws, since });
      return Promise.resolve(summary);
    }),
  };
  return { sink, calls };
}

const sampleSummary: AnalyticsSummary = {
  window: { since: '2026-06-16T00:00:00.000Z' },
  totals: { retrievals: 42, answers: 17, empty_retrieval_rate: 0.1 },
  latency: { p50_ms: 30, p95_ms: 120 },
  confidence: { high: 10, medium: 5, low: 2 },
  router: {
    class_volume: { global_sensemaking: 7, local_fact: 5, multi_hop: 2 },
    fallback_rate: 0.05,
    auto_global_success_rate: 0.9,
  },
};

describe('GET /v1/analytics (M5 T4.1)', () => {
  // M17: analytics is now rag:read-gated (aligned with theo-memory's memory:read
  // metrics), NOT admin-role. A member key carrying rag:read reaches it — so a minted
  // per-tenant dashboard key (role=member, scope rag:read) can read the workspace summary.
  it('test_analytics_member_with_read_reaches — member (rag:read) → 200', async () => {
    const { sink } = makeSink(sampleSummary);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    const res = await app.request('/v1/analytics', { headers: bearer('member') });
    expect(res.status).toBe(200);
  });

  it('issue #86 — per-tier ingest section is present ONLY with ?ingest=true (opt-in, backward-compatible)', async () => {
    const metering: IngestMetering = {
      window: { since: '2026-06-16T00:00:00.000Z' },
      by_tier: {
        fast: { count: 3, avg_latency_ms: 120, avg_chunk_count: 8, total_chunks: 24 },
        hi_res: { count: 1, avg_latency_ms: 900, avg_chunk_count: 5, total_chunks: 5 },
      },
      total_documents: 4,
    };
    const sink: AnalyticsSink = {
      record: () => Promise.resolve(),
      recordIngest: () => Promise.resolve(),
      aggregate: () => Promise.resolve(sampleSummary),
      aggregateIngest: () => Promise.resolve(metering),
      aggregateScale: (_ws: string, cid: string) => Promise.resolve(emptyScaleObservability(cid)),
    };
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });

    // Without ?ingest → no `ingest` field (byte-identical to the base summary).
    const base = (await (await app.request('/v1/analytics', { headers: bearer('member') })).json()) as Record<string, unknown>;
    expect(base['ingest']).toBeUndefined();

    // With ?ingest=true → the per-tier metering section is attached.
    const withIngest = (await (await app.request('/v1/analytics?ingest=true', { headers: bearer('member') })).json()) as { ingest?: IngestMetering };
    expect(withIngest.ingest).toEqual(metering);
  });

  it('test_analytics_returns_aggregates — admin gets the summary', async () => {
    const { sink } = makeSink(sampleSummary);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    const res = await app.request('/v1/analytics', { headers: bearer('admin') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary;
    expect(body.totals.retrievals).toBe(42);
    expect(body.latency.p95_ms).toBe(120);
    expect(body.confidence.high).toBe(10);
  });

  it('test_analytics_empty_returns_zeros', async () => {
    const zeros: AnalyticsSummary = {
      window: { since: '2026-06-16T00:00:00.000Z' },
      totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
      latency: { p50_ms: 0, p95_ms: 0 },
      confidence: { high: 0, medium: 0, low: 0 },
      router: { class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 },
    };
    const { sink } = makeSink(zeros);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    const res = await app.request('/v1/analytics', { headers: bearer('owner') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary;
    expect(body.totals.retrievals).toBe(0);
    expect(body.latency.p50_ms).toBe(0);
  });

  it('test_analytics_malformed_since_returns_422 (EC-1)', async () => {
    const { sink } = makeSink(sampleSummary);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    const res = await app.request('/v1/analytics?since=garbage', { headers: bearer('admin') });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_request');
  });

  it('test_analytics_workspace_scoped — aggregate called with caller workspace', async () => {
    const { sink, calls } = makeSink(sampleSummary);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    await app.request('/v1/analytics', { headers: bearer('admin') });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ws).toBe(WS);
  });

  it('test_analytics_surfaces_router_counters (v7 M5)', async () => {
    // The three dashboard counters flow through /v1/analytics unchanged.
    const { sink } = makeSink(sampleSummary);
    const app = createApp({ authVerifier: roleVerifier, analyticsSink: sink });
    const res = await app.request('/v1/analytics', { headers: bearer('member') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyticsSummary;
    expect(body.router.class_volume).toEqual({ global_sensemaking: 7, local_fact: 5, multi_hop: 2 });
    expect(body.router.fallback_rate).toBe(0.05);
    expect(body.router.auto_global_success_rate).toBe(0.9);
  });
});
