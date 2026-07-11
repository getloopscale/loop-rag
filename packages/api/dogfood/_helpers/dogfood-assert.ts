/**
 * ROADMAP-dogfood DF1 — tiny shared sub-case helpers for HTTP scenarios (DRY across the
 * per-endpoint-group scenarios). No mocks — every call is real HTTP.
 */
import type { ScenarioResult } from './evidence.js';

export interface Sub {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

/** Record a sub-case asserting an HTTP status equals one of `expected`. */
export function statusSub(name: string, actual: number, ...expected: number[]): Sub {
  const passed = expected.includes(actual);
  return { name, passed, ...(passed ? {} : { error: `expected ${expected.join('|')}, got ${actual}` }) };
}

/** Wrap a sub-case body so a throw becomes a `fail` (never escapes the runner). */
export async function guard(name: string, body: () => Promise<Sub>): Promise<Sub> {
  try {
    return await body();
  } catch (err) {
    return { name, passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Fold sub-cases into a `ScenarioResult`. */
export function finalize(id: string, subs: readonly Sub[], startMs: number): ScenarioResult {
  const passed = subs.filter((s) => s.passed).length;
  const failed = subs.length - passed;
  return {
    id,
    outcome: failed === 0 ? 'pass' : passed === 0 ? 'fail' : 'partial',
    sub_cases: subs.length,
    passed,
    failed,
    duration_ms: Date.now() - startMs,
    ...(failed > 0 ? { errors: subs.filter((s) => !s.passed).map((s) => `${s.name}: ${s.error ?? 'failed'}`) } : {}),
  };
}
