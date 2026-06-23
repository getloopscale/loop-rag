import { describe, expect, it } from 'vitest';

import type { Pool } from 'pg';

import { resolveAnalyticsSink } from './analytics-selection.js';
import { createNoopAnalyticsSink, type AnalyticsSink } from '../store/analytics-sink.js';

// A pool we never actually call (selection is pure — it only branches on presence).
const fakePool = {} as Pool;

describe('resolveAnalyticsSink (M5)', () => {
  it('test_resolve_explicit_wins', () => {
    const explicit = createNoopAnalyticsSink();
    const got = resolveAnalyticsSink({ explicit, pool: fakePool, env: {} });
    expect(got).toBe(explicit);
  });

  it('test_resolve_off_returns_noop_even_with_pool', async () => {
    // LOOPKNOWLEDGE_ANALYTICS=off gates the DB write itself — returns no-op despite a pool.
    const sink = resolveAnalyticsSink({ pool: fakePool, env: { LOOPKNOWLEDGE_ANALYTICS: 'off' } });
    // no-op aggregate returns zeros (does not touch the pool)
    const s = await sink.aggregate('ws_1', new Date('2026-06-23T00:00:00.000Z'));
    expect(s.totals.retrievals).toBe(0);
  });

  it('test_resolve_no_pool_returns_noop', async () => {
    const sink = resolveAnalyticsSink({ env: {} });
    const s = await sink.aggregate('ws_1', new Date('2026-06-23T00:00:00.000Z'));
    expect(s.totals.answers).toBe(0);
  });

  it('test_resolve_pool_returns_a_sink', () => {
    const sink: AnalyticsSink = resolveAnalyticsSink({ pool: fakePool, env: {} });
    // It resolves to a concrete sink (the pg impl); we don't exercise the pool here.
    expect(typeof sink.record).toBe('function');
    expect(typeof sink.aggregate).toBe('function');
  });
});
