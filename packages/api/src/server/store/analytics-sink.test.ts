import { describe, expect, it } from 'vitest';

import type { Pool } from 'pg';

import { createNoopAnalyticsSink, emptyAnalyticsSummary, type QueryEvent } from './analytics-sink.js';
import { createPostgresAnalyticsSink } from './analytics-sink-pg.js';

const sampleEvent: QueryEvent = {
  workspace_id: 'ws_1',
  operation: 'retrieval',
  strategy: 'vector',
  top_k: 5,
  result_count: 3,
  empty_retrieval: false,
  latency_ms: 12,
};

describe('AnalyticsSink — no-op (M5)', () => {
  it('test_noop_sink_records_nothing', async () => {
    const sink = createNoopAnalyticsSink();
    await expect(sink.record(sampleEvent)).resolves.toBeUndefined();
  });

  it('test_noop_aggregate_returns_zeros', async () => {
    const sink = createNoopAnalyticsSink();
    const since = new Date('2026-06-23T00:00:00.000Z');
    const summary = await sink.aggregate('ws_1', since);
    expect(summary).toEqual(emptyAnalyticsSummary(since));
    expect(summary.totals.retrievals).toBe(0);
    expect(summary.latency.p50_ms).toBe(0);
    // ROADMAP-v7 M5 — the empty summary carries safe router counters (no divide-by-zero).
    expect(summary.router).toEqual({ class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 });
  });
});

describe('AnalyticsSink — Postgres fail-soft (M5 ADR D2)', () => {
  it('test_pg_sink_record_never_throws_on_db_error', async () => {
    // A pool whose every query rejects — drizzle's insert await will reject,
    // and record() MUST swallow it (fail-soft) so the request is never broken.
    const throwingPool = {
      query: () => Promise.reject(new Error('connection reset')),
    } as unknown as Pool;
    const warns: string[] = [];
    const sink = createPostgresAnalyticsSink(throwingPool, {
      info: () => {},
      warn: (_obj, msg) => warns.push(msg),
      error: () => {},
    });
    await expect(sink.record(sampleEvent)).resolves.toBeUndefined();
    expect(warns).toContain('analytics_write_failed');
  });
});
