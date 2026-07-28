/**
 * v9-M3 T1.2 — per-provider external-call outcome metrics.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T1.2 (ADR D4)
 *
 * This ships BEFORE any breaker threshold exists, and that ordering is the point:
 * D4 forbids choosing a threshold before the measurement that justifies it. The
 * reference corpus is a warning rather than a model here — not one of the ten projects
 * emits a single numeric metric or state-transition event from its breaker, so an
 * operator cannot answer "when did the breaker for provider X open?" from any of them,
 * and one swallows its breaker's own internal errors in three bare `catch` blocks.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Logger } from '../shared/logger.js';

import { NOOP_RECORDER, createExternalCallRecorder } from './external-call-metrics.js';

function capturingLogger(): { logger: Logger; lines: { obj: Record<string, unknown>; msg: string }[] } {
  const lines: { obj: Record<string, unknown>; msg: string }[] = [];
  const push = (obj: Record<string, unknown>, msg: string): void => {
    lines.push({ obj, msg });
  };
  return { logger: { info: push, warn: push, error: push }, lines };
}

describe('createExternalCallRecorder', () => {
  it('test_recorder_counts_outcomes_per_provider', () => {
    const r = createExternalCallRecorder();

    r.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 120 });
    r.record({ provider: 'openai', outcome: 'retryable_failure', attempt: 1, max: 3, latencyMs: 820 });
    r.record({ provider: 'anthropic', outcome: 'success', attempt: 0, max: 3, latencyMs: 90 });

    const snap = r.snapshot();
    expect(snap.get('openai:success')).toBe(1);
    expect(snap.get('openai:retryable_failure')).toBe(1);
    expect(snap.get('anthropic:success')).toBe(1);
    expect(snap.size).toBe(3);
  });

  it('test_recorder_never_throws_when_the_sink_fails', () => {
    // Observe-only invariant: a failure INSIDE the recorder must never become a
    // provider failure. The counter must still move — losing the measurement because
    // the log sink broke is the silent degradation this milestone exists to remove.
    const exploding: Logger = {
      info: () => {
        throw new Error('sink down');
      },
      warn: () => {
        throw new Error('sink down');
      },
      error: () => {
        throw new Error('sink down');
      },
    };
    const r = createExternalCallRecorder({ logger: exploding });

    expect(() =>
      r.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 5 }),
    ).not.toThrow();
    expect(r.snapshot().get('openai:success')).toBe(1);
  });

  it('test_recorder_never_throws_when_the_tracer_fails', () => {
    const explodingTracer = {
      startSpan: () => {
        throw new Error('tracer down');
      },
    } as never;
    const r = createExternalCallRecorder({ tracer: explodingTracer });

    expect(() =>
      r.record({ provider: 'openai', outcome: 'terminal_failure', attempt: 0, max: 3, latencyMs: 5 }),
    ).not.toThrow();
    expect(r.snapshot().get('openai:terminal_failure')).toBe(1);
  });

  it('test_recorder_emits_structured_retry_field', () => {
    // The one instrumentation shape worth copying verbatim from the prior art. The
    // EXACT key names matter: a dashboard keyed on `retry.attempt` breaks silently if
    // this drifts to `retries` or `attemptNumber`.
    const { logger, lines } = capturingLogger();
    const r = createExternalCallRecorder({ logger });

    r.record({ provider: 'openai', outcome: 'retryable_failure', attempt: 2, max: 3, latencyMs: 700, waited: 1.5 });

    expect(lines).toHaveLength(1);
    expect(lines[0]?.obj['retry']).toEqual({ attempt: 2, max: 3, waited: 1.5 });
    expect(lines[0]?.obj['provider']).toBe('openai');
    expect(lines[0]?.obj['outcome']).toBe('retryable_failure');
  });

  it('test_recorder_label_set_is_bounded', () => {
    // Cardinality guard (negative case). `workspaceId` is unbounded — it belongs on the
    // span attribute and the log line, where per-request cardinality is fine, and NEVER
    // on a counter key. The observability middleware already sets this precedent by
    // using the route template rather than the concrete path.
    const { logger, lines } = capturingLogger();
    const r = createExternalCallRecorder({ logger });

    r.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 5, workspaceId: 'ws_secret_1' });

    for (const key of r.snapshot().keys()) {
      expect(key).not.toContain('ws_secret_1');
    }
    expect(r.snapshot().size).toBe(1);
    expect([...r.snapshot().keys()]).toEqual(['openai:success']);
    // ...but it IS present on the log line, where it is diagnosable.
    expect(lines[0]?.obj['workspace_id']).toBe('ws_secret_1');
  });

  it('test_recorder_counts_unclassified_failures_as_a_distinct_outcome', () => {
    // EC-3 — the classifier's "unknown shape → terminal" default suppresses BOTH retry
    // and breaker counting. That is strictly worse than the pre-milestone behaviour,
    // where every non-abort failure was retried. This counter is what turns that blind
    // spot into a visible signal: non-zero in production means a vendor error shape is
    // escaping classification.
    const r = createExternalCallRecorder();

    r.record({ provider: 'cohere', outcome: 'unclassified', attempt: 0, max: 3, latencyMs: 40 });

    expect(r.snapshot().get('cohere:unclassified')).toBe(1);
  });

  it('test_recorder_accepts_every_declared_outcome', () => {
    const r = createExternalCallRecorder();
    const outcomes = [
      'success', 'retryable_failure', 'terminal_failure',
      'rejected_by_breaker', 'deadline_exceeded', 'unclassified',
    ] as const;

    for (const outcome of outcomes) {
      r.record({ provider: 'openai', outcome, attempt: 0, max: 1, latencyMs: 1 });
    }

    expect(r.snapshot().size).toBe(outcomes.length);
  });

  it('test_noop_recorder_records_nothing_and_never_throws', () => {
    // The default must be a no-op so core provider tests need no telemetry stub —
    // mirroring the no-op tracer pattern observability.ts documents.
    expect(() =>
      NOOP_RECORDER.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 1 }),
    ).not.toThrow();
    expect(NOOP_RECORDER.snapshot().size).toBe(0);
  });

  // --- Concurrency (plan § T1.2 Concurrency tests) ---------------------------

  it('snapshot counts are exact under N concurrent records (no Lost Update)', async () => {
    const r = createExternalCallRecorder();
    const N = 500;

    await Promise.all(
      Array.from({ length: N }, async () => {
        await Promise.resolve();
        r.record({ provider: 'openai', outcome: 'retryable_failure', attempt: 0, max: 3, latencyMs: 1 });
      }),
    );

    expect(r.snapshot().get('openai:retryable_failure')).toBe(N);
  });

  it('snapshot is isolated — a later record does not mutate an earlier snapshot', () => {
    // A leaked live reference would make an integration assertion racy: the value read
    // after the workload would keep changing under the assertion.
    const r = createExternalCallRecorder();
    r.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 1 });

    const before = r.snapshot();
    r.record({ provider: 'openai', outcome: 'success', attempt: 0, max: 3, latencyMs: 1 });

    expect(before.get('openai:success')).toBe(1);
    expect(r.snapshot().get('openai:success')).toBe(2);
  });

  it('a span attribute carries the provider and outcome for trace correlation', () => {
    const end = vi.fn();
    const setAttribute = vi.fn();
    const tracer = { startSpan: vi.fn(() => ({ setAttribute, end })) } as never;
    const r = createExternalCallRecorder({ tracer });

    r.record({ provider: 'openai', outcome: 'rejected_by_breaker', attempt: 0, max: 3, latencyMs: 0 });

    expect(setAttribute).toHaveBeenCalledWith('external.provider', 'openai');
    expect(setAttribute).toHaveBeenCalledWith('external.outcome', 'rejected_by_breaker');
    expect(end).toHaveBeenCalledTimes(1);
  });
});
