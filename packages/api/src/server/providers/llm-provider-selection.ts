/**
 * R4.1.5 T4.1 (per plan ADR D6) — shared LlmProvider selection helper.
 * Mirrors `embedder-selection.ts` byte-for-byte at the role level.
 *
 * Selection rule:
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else (M7): `LOOPKNOWLEDGE_LLM_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` set → Anthropic.
 *   3. Else: OpenAI when `OPENAI_API_KEY` is set (length > 0).
 *   4. Else: stub LlmProvider (deterministic — per R1.5 EC-4).
 *
 * M7 (multi-provider): the Anthropic branch removes single-vendor lock-in;
 * the grader (M0) + query-rewriter (M1) consume this helper, so they inherit
 * the selected provider automatically. OpenAI stays the default when
 * `LOOPKNOWLEDGE_LLM_PROVIDER` is unset.
 *
 * Per plan ADR D6 the helper is ≤ 30 LoC pure selection — no logging,
 * no side-effects. Callers add observability at their own layer.
 */
import {
  createAnthropicLlmProvider,
  createOpenAILlmProvider,
  createStubLlmProvider,
} from 'looprag/llm-providers';
import type { LlmProvider } from 'looprag/llm-providers';
import type { BreakerRegistry } from 'looprag/resilience';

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

export function selectLlmProvider(opts: SelectLlmProviderOptions = {}): LlmProvider {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;

  // M7: explicit Anthropic selection (env-keyed) before the OpenAI default.
  const provider = (env['LOOPKNOWLEDGE_LLM_PROVIDER'] ?? '').toLowerCase();
  const anthropicKey = env['ANTHROPIC_API_KEY'] ?? '';
  if (provider === 'anthropic' && anthropicKey.length > 0) {
    return createAnthropicLlmProvider({ apiKey: anthropicKey });
  }

  const apiKey = env['OPENAI_API_KEY'] ?? '';
  return apiKey.length > 0
    ? createOpenAILlmProvider({
        apiKey,
        // v9-M3 T2.2: only the OpenAI branch is guarded in this task. Anthropic joins in
        // T3.1, after its own per-SDK audit — the stub needs no breaker (it makes no
        // external call), and claiming otherwise would be resilience theatre.
        ...(opts.breakers !== undefined ? { breakers: opts.breakers } : {}),
      })
    : createStubLlmProvider();
}
