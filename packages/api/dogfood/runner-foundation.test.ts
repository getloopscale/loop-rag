/**
 * Unit tests for the r4-api-dogfood-live-foundation additions to the runner +
 * evidence renderer: bounded boss.stop (EC-1) + latency-field rendering.
 * The full real-ingest + real-metrics path is proven by the LIVE dogfood-run
 * (Goal gate — evidence with openai_cost_usd > 0 + s002 outcome=pass).
 */
import { describe, expect, it } from 'vitest';

import { buildFrontmatter, type EvidencePayload } from './_helpers/evidence.js';
import { boundedStop } from './runner.js';

describe('boundedStop (EC-1)', () => {
  it('test_runner_bounded_boss_stop_does_not_hang', async () => {
    // A boss whose stop() never resolves must NOT hang — the bounded race wins.
    const wedgedBoss = { stop: () => new Promise<never>(() => undefined) };
    const start = Date.now();
    await boundedStop(wedgedBoss, 50);
    expect(Date.now() - start).toBeLessThan(2000); // returned via the timeout, not the never-resolving stop
  });

  it('returns promptly when stop resolves before the timeout', async () => {
    let stopped = false;
    const goodBoss = { stop: () => { stopped = true; return Promise.resolve(); } };
    await boundedStop(goodBoss, 5000);
    expect(stopped).toBe(true);
  });

  it('never throws when stop rejects', async () => {
    const throwingBoss = { stop: () => Promise.reject(new Error('stop failed')) };
    await expect(boundedStop(throwingBoss, 1000)).resolves.toBeUndefined();
  });
});

describe('evidence render — latency fields (T1.3)', () => {
  const base: EvidencePayload = {
    verdict: 'DOGFOOD_PASS',
    slice: 'unscoped',
    results: [],
    regression: { baseline_evidence: null, new_failures: [], recovered: [] },
    duration_ms: 100,
    openai_tokens_in: 38,
    openai_tokens_out: 0,
    openai_cost_usd: 0.0000008,
    latency_p50_ms: 9.32,
    latency_p95_ms: 38.86,
    summary: 'test',
  };

  it('test_evidence_render_includes_latency_lines', () => {
    const md = buildFrontmatter(base, '2026-06-22-000000-unscoped');
    expect(md).toContain('latency_p50_ms: 9.32');
    expect(md).toContain('latency_p95_ms: 38.86');
    // F-dom-3: sub-cent cost rendered at 8 dp → visibly non-zero (0.0000008 → 0.00000080)
    expect(md).toContain('openai_cost_usd: 0.00000080');
  });

  // ROADMAP-v5 M3: the GQSR north-star + cost-per-1k-chunks satellite serialize into the frontmatter.
  it('test_evidence_render_includes_gqsr_and_cost_fields', () => {
    const md = buildFrontmatter(
      { ...base, gqsr: 0, gqsr_global_queries: 1, gqsr_accepted: 0, cost_per_1k_chunks: 0.1, chunks_ingested: 500 },
      '2026-07-12-000000-graphrag-v5-m3',
    );
    expect(md).toContain('gqsr: 0');
    expect(md).toContain('gqsr_global_queries: 1');
    expect(md).toContain('gqsr_accepted: 0');
    expect(md).toContain('cost_per_1k_chunks: 0.1');
    expect(md).toContain('chunks_ingested: 500');
  });

  it('test_evidence_render_defaults_gqsr_fields_when_absent', () => {
    // older evidence predate the M3 fields → defaults (gqsr 0, cost null)
    const md = buildFrontmatter(base, '2026-06-22-000000-unscoped');
    expect(md).toContain('gqsr: 0');
    expect(md).toContain('cost_per_1k_chunks: null');
  });
});
