/**
 * M5 rag-analytics — real-pgvector integration (T3.1 / Final Validation).
 * Proves: query_events rows persist via the pg sink; the persisted row carries
 * NO raw-text column (privacy by shape); aggregate() computes live counts +
 * percentiles + confidence distribution; empty window → zeros (EC-3).
 * Skips when LOOPKNOWLEDGE_PG_URI absent.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPostgresAnalyticsSink } from '../../src/server/store/analytics-sink-pg.js';
import type { QueryEvent } from '../../src/server/store/analytics-sink.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'ws_m5_analytics_test';

async function seedWorkspace(): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [WS, 'm5-test']);
  await pool.query('DELETE FROM query_events WHERE workspace_id = $1', [WS]);
}

function ev(over: Partial<QueryEvent> = {}): QueryEvent {
  return {
    workspace_id: WS,
    operation: 'retrieval',
    strategy: 'vector',
    top_k: 5,
    result_count: 3,
    empty_retrieval: false,
    latency_ms: 20,
    ...over,
  };
}

describeIntegration('AnalyticsSink pg (M5 real pgvector)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('integration_query_events_persist_without_text_column', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);

    await sink.record(ev({ operation: 'retrieval', result_count: 2, empty_retrieval: false }));
    await sink.record(ev({ operation: 'answer', result_count: 0, empty_retrieval: true, confidence: 'low', prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));

    // The persisted rows exist…
    const { rows } = await pool.query<{ operation: string }>(
      'SELECT operation FROM query_events WHERE workspace_id = $1 ORDER BY operation',
      [WS],
    );
    expect(rows.map((r) => r.operation)).toEqual(['answer', 'retrieval']);

    // …and the TABLE has NO raw-text column (privacy invariant, schema-enforced).
    const { rows: cols } = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'query_events'",
    );
    const names = cols.map((c) => c.column_name);
    for (const forbidden of ['query', 'question', 'text', 'answer', 'prompt', 'content']) {
      expect(names, `forbidden PII column ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('integration_aggregate_computes_live_summary', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);

    await sink.record(ev({ operation: 'retrieval', result_count: 5, empty_retrieval: false, latency_ms: 10 }));
    await sink.record(ev({ operation: 'retrieval', result_count: 0, empty_retrieval: true, latency_ms: 30 }));
    await sink.record(ev({ operation: 'answer', result_count: 2, empty_retrieval: false, latency_ms: 50, confidence: 'high' }));

    const summary = await sink.aggregate(WS, new Date(Date.now() - 60_000));
    expect(summary.totals.retrievals).toBe(2);
    expect(summary.totals.answers).toBe(1);
    expect(summary.totals.empty_retrieval_rate).toBeCloseTo(1 / 3, 2);
    expect(summary.latency.p50_ms).toBeGreaterThan(0);
    expect(summary.confidence.high).toBe(1);
  });

  it('integration_aggregate_empty_window_is_zeros', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);
    // Window starts in the future → no events → zeros (EC-3, percentile NULL→0).
    const summary = await sink.aggregate(WS, new Date(Date.now() + 60_000));
    expect(summary.totals.retrievals).toBe(0);
    expect(summary.latency.p50_ms).toBe(0);
    expect(summary.confidence.high).toBe(0);
  });
});
