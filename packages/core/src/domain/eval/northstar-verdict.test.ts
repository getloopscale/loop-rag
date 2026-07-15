/**
 * ROADMAP-v8 M8 T1.1 — the pure north-star verdict.
 *
 * Three-way (ADR-M8-1): MET (global proven at scale on answer quality), FALSIFIED (global clearly loses),
 * INCONCLUSIVE (the honest CONDITIONAL-GO reading — the gold-free proxy supports global at scale but the
 * gold/answer-quality signal does not confirm it, so production stays vector/opt-in).
 */
import { describe, expect, it } from 'vitest';

import { computeNorthStarVerdict } from './northstar-verdict.js';

describe('computeNorthStarVerdict (three-way scale north-star)', () => {
  it('test_northstar_inconclusive_when_proxy_grows_but_gold_favors_vector', () => {
    // Arrange — M2: advantage grows with scale (slope>0, positive); v7-M7 gold: vector beats router;
    // answer-quality NOT confirmed. This is the actual v8 evidence.
    const r = computeNorthStarVerdict({
      scaleSlope: 0.1202,
      scaleAdvantagePositive: true,
      goldRouterGs: 0.3667,
      goldVectorGs: 0.7167,
      answerQualityConfirmed: false,
    });
    expect(r.verdict).toBe('NORTH_STAR_INCONCLUSIVE');
    expect(r.proxyGrowsWithScale).toBe(true);
    expect(r.goldFavorsVector).toBe(true);
    expect(r.productionChanged).toBe(false);
  });

  it('test_northstar_met_when_answer_quality_confirmed_and_global_ahead', () => {
    // The future GO state: answer-quality confirmed AND proxy positive AND gold favors global.
    const r = computeNorthStarVerdict({
      scaleSlope: 0.12,
      scaleAdvantagePositive: true,
      goldRouterGs: 0.72,
      goldVectorGs: 0.37,
      answerQualityConfirmed: true,
    });
    expect(r.verdict).toBe('NORTH_STAR_MET');
    expect(r.goldFavorsVector).toBe(false);
    expect(r.productionChanged).toBe(true);
  });

  it('test_northstar_falsified_when_proxy_declines_and_gold_favors_vector', () => {
    // Clear NO-GO: proxy advantage declines with scale AND is not positive AND gold favors vector.
    const r = computeNorthStarVerdict({
      scaleSlope: -0.05,
      scaleAdvantagePositive: false,
      goldRouterGs: 0.30,
      goldVectorGs: 0.72,
      answerQualityConfirmed: false,
    });
    expect(r.verdict).toBe('NORTH_STAR_FALSIFIED');
    expect(r.productionChanged).toBe(false);
  });

  it('test_northstar_inconclusive_reason_matches_state_when_answer_quality_confirmed_but_gold_favors_vector', () => {
    // Review LOW (M5 DEBT-2 lesson): when answer-quality WAS confirmed but gold still favors vector, the
    // INCONCLUSIVE reason must NOT assert "answer-quality not yet confirmed" — it must reflect the real state.
    const r = computeNorthStarVerdict({
      scaleSlope: 0.12,
      scaleAdvantagePositive: true,
      goldRouterGs: 0.3667,
      goldVectorGs: 0.7167,
      answerQualityConfirmed: true,
    });
    expect(r.verdict).toBe('NORTH_STAR_INCONCLUSIVE');
    expect(r.reason).toMatch(/answer-quality was confirmed but the gold recall/i);
    expect(r.reason).not.toMatch(/not yet confirmed/i);
  });

  it('test_northstar_reports_production_unchanged_on_inconclusive', () => {
    // INCONCLUSIVE never flips production (Rule 4 — never a blanket flip on the proxy alone).
    const r = computeNorthStarVerdict({
      scaleSlope: 0.12,
      scaleAdvantagePositive: true,
      goldRouterGs: 0.3667,
      goldVectorGs: 0.7167,
      answerQualityConfirmed: false,
    });
    expect(r.productionChanged).toBe(false);
    expect(r.reason).toMatch(/inconclusive|answer.quality/i);
  });
});
