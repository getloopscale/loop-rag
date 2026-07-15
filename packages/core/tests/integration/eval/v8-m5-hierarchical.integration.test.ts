/**
 * ROADMAP-v8 M5 T3.1 — integration test proving the per-level driver sweeps both level policies over
 * ≥3 runs via an INJECTED `measureLevel` seam, aggregates mean±std, and computes the verdict.
 * Deterministic — NO OpenAI/Postgres (the real run is the separate `eval:v8-m5` command).
 */
import { describe, expect, it } from 'vitest';

import { renderM5Audit, runV8M5 } from '../../../eval/run-v8-m5-hierarchical.js';

describe('v8-m5 hierarchical driver (injected fakes)', () => {
  it('test_v8_m5_aggregates_per_level_and_verdicts', async () => {
    // Arrange — all-levels measures 0.6, level-0 measures 0.4 (each run), 3 runs.
    const measureLevel = (allLevels: boolean): Promise<number> => Promise.resolve(allLevels ? 0.6 : 0.4);

    // Act
    const result = await runV8M5({ measureLevel, runs: 3 });

    // Assert — per-level means + a CHANGE verdict (delta 0.2 ≥ 0.10 margin).
    expect(result.l0.mean).toBeCloseTo(0.4, 10);
    expect(result.all.mean).toBeCloseTo(0.6, 10);
    expect(result.runsL0).toBe(3);
    expect(result.runsAll).toBe(3);
    expect(result.flag).toBeUndefined();
    expect(result.verdict.verdict).toBe('CHANGE_TO_ALL_LEVELS');
  });

  it('test_v8_m5_stays_when_level0_wins', async () => {
    // Arrange — level-0 wins (0.6 vs all-levels 0.5) → STAY (production unchanged, v7-M4 discipline).
    const measureLevel = (allLevels: boolean): Promise<number> => Promise.resolve(allLevels ? 0.5 : 0.6);
    const result = await runV8M5({ measureLevel, runs: 3 });
    expect(result.verdict.verdict).toBe('STAY_LEVEL_0');
  });

  it('test_v8_m5_excludes_errored_run_and_flags_insufficient', async () => {
    // Arrange — all-levels throws on 2 of 3 runs → < 3 usable → insufficient_runs (no fabricated verdict).
    let allCall = 0;
    const measureLevel = (allLevels: boolean): Promise<number> => {
      if (!allLevels) return Promise.resolve(0.4);
      allCall += 1;
      return allCall === 1 ? Promise.resolve(0.6) : Promise.reject(new Error('ingest failed'));
    };
    const result = await runV8M5({ measureLevel, runs: 3, onRunError: () => {} });
    expect(result.runsAll).toBe(1); // 2 excluded
    expect(result.flag).toBe('insufficient_runs');
    // DEBT-2: under insufficient_runs the driver MUST NOT leak a definitive per-level policy — a
    // consumer keying on `verdict.verdict` would otherwise read a CHANGE/STAY the guard meant to suppress.
    expect(result.verdict.verdict).toBe('INSUFFICIENT_RUNS');
  });

  it('test_v8_m5_render_audit_marks_insufficient_verdict', async () => {
    // The rendered audit must surface the INSUFFICIENT_RUNS verdict, not a definitive one, so the
    // roadmap flip / any reader cannot mistake an under-powered run for a rigorous result.
    let allCall = 0;
    const measureLevel = (allLevels: boolean): Promise<number> => {
      if (!allLevels) return Promise.resolve(0.4);
      allCall += 1;
      return allCall === 1 ? Promise.resolve(0.9) : Promise.reject(new Error('ingest failed'));
    };
    const result = await runV8M5({ measureLevel, runs: 3, onRunError: () => {} });
    const audit = renderM5Audit(result, '2026-07-15', 'V8_MAX_DOCS=16');
    expect(audit).toContain('INSUFFICIENT_RUNS');
    expect(audit).not.toContain('CHANGE_TO_ALL_LEVELS'); // the 0.9-vs-0.4 delta must NOT surface as CHANGE
  });

  it('test_v8_m5_render_audit_shows_table_and_verdict', async () => {
    const result = await runV8M5({ measureLevel: (a) => Promise.resolve(a ? 0.6 : 0.4), runs: 3 });
    const audit = renderM5Audit(result, '2026-07-14', 'V8_MAX_DOCS=16');
    expect(audit).toContain('# ROADMAP-v8 M5 hierarchical-at-scale');
    expect(audit).toContain('global_l0');
    expect(audit).toContain('global_all');
    expect(audit).toContain('CHANGE_TO_ALL_LEVELS');
    expect(audit).toContain('Reproduce:');
  });
});
