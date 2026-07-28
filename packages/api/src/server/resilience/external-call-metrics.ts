/**
 * Per-provider external-call outcome metrics (v9-M3 T1.2, ADR D4).
 *
 * This exists BEFORE any circuit-breaker threshold does, and the ordering is the whole
 * point. D4 forbids choosing a threshold before the measurement that would justify it:
 * not one threshold in the ten-project reference corpus carries a written rationale, so
 * "pick a number like theirs" is copying a guess. The milestone's Top Risk #1 is a
 * mis-calibrated breaker opening under normal load, and the defence is to make the
 * number cheap to change and loud when wrong — not to hunt for the right one.
 *
 * The corpus is also a warning rather than a model on observability: no reference emits
 * a numeric metric or a state-transition event from any breaker, and one swallows its
 * breaker's internal errors in three bare `catch` blocks. An operator there cannot
 * answer "when did the breaker for provider X open?" at all.
 *
 * SCOPE, stated plainly: theo-rag has no metrics backend, and this milestone does not
 * introduce one. `@opentelemetry/api` is present but wired for TRACES only. What ships
 * here is the smallest thing that satisfies the DoD bullet — an in-process counter map
 * with a readable snapshot (so an integration test can assert it moved), plus span
 * attributes and one structured log line per call.
 */
import { type Tracer, trace } from '@opentelemetry/api';

import type { Logger } from '../shared/logger.js';

/**
 * The bounded outcome label set.
 *
 * `unclassified` exists per EC-3: it is the visible signal that a vendor error shape
 * escaped `classifyExternalFailure` and is therefore being neither retried nor counted
 * toward a breaker. A non-zero value in production is an alarm, not noise.
 */
export type ExternalCallOutcome =
  | 'success'
  | 'retryable_failure'
  | 'terminal_failure'
  | 'rejected_by_breaker'
  | 'deadline_exceeded'
  | 'unclassified';

export interface ExternalCallEvent {
  /** Bounded enum in practice: `openai` | `anthropic` | `cohere` | `openai-embeddings`. */
  readonly provider: string;
  readonly outcome: ExternalCallOutcome;
  /** Zero-based attempt ordinal within one logical call. */
  readonly attempt: number;
  /** The declared attempt budget this call is drawing from. */
  readonly max: number;
  readonly latencyMs: number;
  /** Seconds slept before this attempt, when a retry layer waited. */
  readonly waited?: number;
  /**
   * Diagnostic only. Deliberately NOT part of the counter key — it is unbounded, and an
   * unbounded label is how a metrics backend falls over. It rides the log line and the
   * span, where per-request cardinality is expected and useful.
   */
  readonly workspaceId?: string;
}

export interface ExternalCallRecorder {
  /**
   * Record one external-call outcome. NEVER throws and NEVER alters the caller's
   * result — the observe-only discipline `observability.ts` already states. A failure
   * inside the recorder must not become a provider failure.
   */
  record(event: ExternalCallEvent): void;
  /** A point-in-time COPY. Key: `${provider}:${outcome}`. */
  snapshot(): ReadonlyMap<string, number>;
}

export interface ExternalCallRecorderDeps {
  readonly tracer?: Tracer;
  readonly logger?: Logger;
}

/**
 * The default recorder: records nothing, never throws.
 *
 * Present so core provider tests need no telemetry stub, mirroring the no-op tracer
 * pattern `observability.ts` documents. `snapshot()` returns a fresh empty map rather
 * than a shared frozen one, so a caller that inspects it cannot observe another
 * caller's state.
 */
export const NOOP_RECORDER: ExternalCallRecorder = {
  record(): void {
    /* intentionally empty — the no-op default */
  },
  snapshot(): ReadonlyMap<string, number> {
    return new Map();
  },
};

/**
 * Build an in-process recorder.
 *
 * Concurrency note: JavaScript's single-threaded event loop makes `counts.set(k, n + 1)`
 * atomic with respect to other `record()` calls — there is no interleaving point between
 * the read and the write because neither awaits. That is why no lock is needed, and the
 * concurrent test asserts the exact total rather than trusting the reasoning.
 */
export function createExternalCallRecorder(deps: ExternalCallRecorderDeps = {}): ExternalCallRecorder {
  const counts = new Map<string, number>();
  const tracer = deps.tracer ?? trace.getTracer('@usetheo/rag-api');
  const logger = deps.logger;

  return {
    record(event: ExternalCallEvent): void {
      // The counter first, and OUTSIDE the try that guards the sinks: losing the
      // measurement because a log sink broke is precisely the silent degradation this
      // module exists to remove.
      const key = `${event.provider}:${event.outcome}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);

      try {
        const span = tracer.startSpan('external.call');
        span.setAttribute('external.provider', event.provider);
        span.setAttribute('external.outcome', event.outcome);
        span.setAttribute('external.attempt', event.attempt);
        span.setAttribute('external.latency_ms', event.latencyMs);
        if (event.workspaceId !== undefined) span.setAttribute('workspace.id', event.workspaceId);
        span.end();
      } catch {
        // Observe-only: a tracer fault must not surface as a provider fault. Not a
        // swallowed error in the `error-handling.md § 5` sense — the outcome it was
        // reporting is already recorded on the counter above, so nothing is lost.
      }

      try {
        logger?.info(
          {
            provider: event.provider,
            outcome: event.outcome,
            latency_ms: event.latencyMs,
            // Copied verbatim in SHAPE from the best instrumentation in the reference
            // corpus. The exact key names are the contract a dashboard binds to.
            retry: { attempt: event.attempt, max: event.max, waited: event.waited },
            ...(event.workspaceId !== undefined ? { workspace_id: event.workspaceId } : {}),
          },
          'external_call',
        );
      } catch {
        // As above.
      }
    },

    snapshot(): ReadonlyMap<string, number> {
      // A COPY, not the live map: a leaked reference would make an integration
      // assertion racy, because the value would keep moving under the assertion.
      return new Map(counts);
    },
  };
}
