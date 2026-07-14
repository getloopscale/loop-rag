/**
 * ROADMAP-v8 M4 T3.1 — the cost-envelope harness core proven via an INJECTED `measure` seam.
 * Deterministic, zero OpenAI/Postgres — the real ingest is the separate `eval:v8-m4-cost` command.
 */
import { describe, expect, it } from 'vitest';

import {
  envelopeFromDogfoodEvidence,
  IngestCostCeilingExceededError,
  renderEnvelopeAudit,
  runCostEnvelope,
  type IngestEnvelope,
} from '../../../eval/ingest-cost-envelope.js';

const envelope = (over: Partial<IngestEnvelope>): IngestEnvelope => ({
  chunks_ingested: 100,
  tokens_in: 5000,
  tokens_out: 1000,
  cost_usd: 0.02,
  cost_per_1k_chunks: 0.2,
  wall_clock_ms: 4200,
  ...over,
});

describe('runCostEnvelope (fail-closed cost ceiling)', () => {
  it('test_cost_envelope_within_ceiling_returns_result', async () => {
    // Arrange — cost 0.2 USD/1k under a 0.5 ceiling.
    const result = await runCostEnvelope({ measure: () => Promise.resolve(envelope({})), ceilingUsdPer1k: 0.5 });

    // Assert — within budget, all fields present.
    expect(result.within_ceiling).toBe(true);
    expect(result.cost_per_1k_chunks).toBe(0.2);
    expect(result.ceiling_usd_per_1k).toBe(0.5);
    expect(result.wall_clock_ms).toBe(4200);
  });

  it('test_cost_envelope_over_ceiling_fails_closed', async () => {
    // Arrange — cost 0.9 USD/1k over a 0.5 ceiling → fail-closed typed error with both figures.
    const measure = (): Promise<IngestEnvelope> => Promise.resolve(envelope({ cost_per_1k_chunks: 0.9 }));

    // Act + Assert
    await expect(runCostEnvelope({ measure, ceilingUsdPer1k: 0.5 })).rejects.toBeInstanceOf(IngestCostCeilingExceededError);
    await runCostEnvelope({ measure, ceilingUsdPer1k: 0.5 }).catch((e: unknown) => {
      expect(e).toBeInstanceOf(IngestCostCeilingExceededError);
      const err = e as IngestCostCeilingExceededError;
      expect(err.costPer1kChunks).toBe(0.9);
      expect(err.ceilingUsdPer1k).toBe(0.5);
    });
  });

  it('test_zero_chunks_null_cost_per_1k', async () => {
    // Arrange — 0 chunks → cost_per_1k null, no NaN, vacuously within budget.
    const result = await runCostEnvelope({
      measure: () => Promise.resolve(envelope({ chunks_ingested: 0, cost_per_1k_chunks: null })),
      ceilingUsdPer1k: 0.5,
    });

    // Assert
    expect(result.cost_per_1k_chunks).toBeNull();
    expect(result.within_ceiling).toBe(true);
    expect(Number.isNaN(result.cost_per_1k_chunks as unknown as number)).toBe(false);
  });

  it('test_cost_envelope_reports_partial_ingest_honestly', async () => {
    // EC-2 — a partial ingest (fewer chunks than intended) computes cost-per-1k on the REAL denominator.
    const result = await runCostEnvelope({
      measure: () => Promise.resolve(envelope({ chunks_ingested: 40, cost_usd: 0.02, cost_per_1k_chunks: 0.5 })),
      ceilingUsdPer1k: 0.5,
    });

    // Assert — the harness reports the actual chunks + the cost-per-1k on that real denominator.
    expect(result.chunks_ingested).toBe(40);
    expect(result.cost_per_1k_chunks).toBe(0.5);
    expect(result.within_ceiling).toBe(true); // exactly at the ceiling is within
  });

  it('test_envelope_from_dogfood_evidence_projects_real_fields', () => {
    // Reuses the dogfood harness's already-measured real ingest cost (Rule 9).
    const env = envelopeFromDogfoodEvidence({
      chunks_ingested: 120,
      openai_cost_usd: 0.03,
      openai_tokens_in: 8000,
      openai_tokens_out: 1500,
      cost_per_1k_chunks: 0.25,
      duration_ms: 5100,
    });
    expect(env.chunks_ingested).toBe(120);
    expect(env.cost_usd).toBe(0.03);
    expect(env.cost_per_1k_chunks).toBe(0.25);
    expect(env.wall_clock_ms).toBe(5100);
  });

  it('test_envelope_from_evidence_derives_per_1k_when_absent', () => {
    // When the evidence lacks cost_per_1k_chunks, derive it from cost + chunks (null at 0 chunks).
    const env = envelopeFromDogfoodEvidence({ chunks_ingested: 1000, openai_cost_usd: 0.5 });
    expect(env.cost_per_1k_chunks).toBe(0.5);
    const empty = envelopeFromDogfoodEvidence({ chunks_ingested: 0, openai_cost_usd: 0 });
    expect(empty.cost_per_1k_chunks).toBeNull();
  });

  it('test_render_envelope_audit_shows_figures_and_verdict', async () => {
    // The runtime-evidence renderer surfaces the measured figures + the ceiling verdict.
    const result = await runCostEnvelope({ measure: () => Promise.resolve(envelope({})), ceilingUsdPer1k: 0.5 });
    const audit = renderEnvelopeAudit(result, '2026-07-14');
    expect(audit).toContain('# ROADMAP-v8 M4 ingest cost envelope');
    expect(audit).toContain('cost per 1k chunks: 0.2000 USD/1k');
    expect(audit).toContain('within budget: YES');
    expect(audit).toContain('Reproduce:');
  });
});
