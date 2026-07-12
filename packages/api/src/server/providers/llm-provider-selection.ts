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
 * History: the original ADR D7 held a "worker never invokes an LLM"
 * asymmetry (only `createApp` consumed this helper). ROADMAP-v5 M1
 * (ADR-M1-4) deliberately RELAXED it: the worker now imports this helper
 * to generate community reports at ingest, behind
 * `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` (off by default). It is no longer
 * dead code there.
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

export interface SelectLlmProviderOptions {
  /** Explicit LlmProvider injection (test seam). Wins over env-based pick. */
  readonly explicit?: LlmProvider;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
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
    ? createOpenAILlmProvider({ apiKey })
    : createStubLlmProvider();
}
