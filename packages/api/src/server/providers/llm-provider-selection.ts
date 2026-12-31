/**
 * R4.1.5 T4.1 (per plan ADR D6) — shared LlmProvider selection helper.
 * Mirrors `embedder-selection.ts` byte-for-byte at the role level.
 *
 * Selection rule:
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else (M7): `LOOPRAG_LLM_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` set → Anthropic.
 *   3. Else: OpenAI when `OPENAI_API_KEY` is set (length > 0).
 *   4. Else: stub LlmProvider (deterministic — per R1.5 EC-4).
 *
 * M7 (multi-provider): the Anthropic branch removes single-vendor lock-in;
 * the grader (M0) + query-rewriter (M1) consume this helper, so they inherit
 * the selected provider automatically. OpenAI stays the default when
 * `LOOPRAG_LLM_PROVIDER` is unset.
 *
 * Per plan ADR D6 the helper is ≤ 30 LoC pure selection — no logging,
 * no side-effects. Callers add observability at their own layer.
 */
import {
  ANTHROPIC_DEFAULT_MODEL,
  createAnthropicLlmProvider,
  createOpenAILlmProvider,
  createStubLlmProvider,
  OPENAI_DEFAULT_MODEL,
} from 'looprag-core/llm-providers';
import type { LlmProvider } from 'looprag-core/llm-providers';
import { EVIDENCE_TRIALS, type EvidenceTrial } from 'looprag-core/pipeline';
import type { BreakerRegistry } from 'looprag-core/resilience';

export interface SelectLlmProviderOptions {
  /** Explicit LlmProvider injection (test seam). Wins over env-based pick. */
  readonly explicit?: LlmProvider;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * v9-M3 T2.2 — the circuit-breaker registry the selected provider guards its calls
   * with. A REGISTRY, never a resolved breaker: the provider is built once here, but the
   * `(provider, workspaceId)` key is only knowable per call (EC-1). Absent → unguarded,
   * so every existing caller of this helper is unchanged.
   *
   * This parameter is wiring-triad pillar (a) for the whole M3 breaker substrate: with
   * it unthreaded, `cockatiel` is installed, tested and completely inert.
   */
  readonly breakers?: BreakerRegistry;
}

/** Whether the environment selects Anthropic. Without its key the selection falls to OpenAI. */
function selectsAnthropic(env: NodeJS.ProcessEnv): boolean {
  return (env['LOOPRAG_LLM_PROVIDER'] ?? '').toLowerCase() === 'anthropic' && (env['ANTHROPIC_API_KEY'] ?? '').length > 0;
}

export interface AnswerModels {
  /** The model that chooses the passages. */
  readonly choose: string;
  /** The model that writes the answer. */
  readonly write: string;
}

/** The models of the two steps of an answer, of the provider that the environment selects (#543). */
export function selectAnswerModels(env: NodeJS.ProcessEnv = process.env): AnswerModels {
  const byDefault = selectsAnthropic(env) ? ANTHROPIC_DEFAULT_MODEL : OPENAI_DEFAULT_MODEL;
  // `||`: a chart renders an unset value as an empty string.
  return { choose: env['LOOPRAG_CHOICE_MODEL'] || byDefault, write: env['LOOPRAG_ANSWER_MODEL'] || byDefault };
}

/** The changes of the evidence that a measurement turns on. An installation has none. */
export function selectTrials(env: NodeJS.ProcessEnv = process.env): ReadonlySet<EvidenceTrial> {
  const named = (env['LOOPRAG_TRIALS'] ?? '').split(',').map((name) => name.trim()).filter((name) => name !== '');
  const unknown = named.filter((name) => !(EVIDENCE_TRIALS as readonly string[]).includes(name));
  if (unknown.length > 0) throw new Error(`LOOPRAG_TRIALS has unknown names: ${unknown.join(', ')}. Known: ${EVIDENCE_TRIALS.join(', ')}`);
  return new Set(EVIDENCE_TRIALS.filter((name) => named.includes(name)));
}

export function selectLlmProvider(opts: SelectLlmProviderOptions = {}): LlmProvider {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;

  // M7: explicit Anthropic selection (env-keyed) before the OpenAI default.
  if (selectsAnthropic(env)) {
    return createAnthropicLlmProvider({
      apiKey: env['ANTHROPIC_API_KEY'] ?? '',
      ...(opts.breakers !== undefined ? { breakers: opts.breakers } : {}),
    });
  }

  const apiKey = env['OPENAI_API_KEY'] ?? '';
  return apiKey.length > 0
    ? createOpenAILlmProvider({
        apiKey,
        // v9-M3 T3.1: both real branches are guarded. The stub gets no breaker — it
        // makes no external call, and guarding it would be resilience theatre.
        ...(opts.breakers !== undefined ? { breakers: opts.breakers } : {}),
      })
    : createStubLlmProvider();
}
