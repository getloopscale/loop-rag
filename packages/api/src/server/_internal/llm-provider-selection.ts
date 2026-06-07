/**
 * R4.1.5 T4.1 (per plan ADR D6) — shared LlmProvider selection helper.
 * Mirrors `embedder-selection.ts` byte-for-byte at the role level.
 *
 * Selection rule:
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else: OpenAI when `OPENAI_API_KEY` is set (length > 0).
 *   3. Else: stub LlmProvider (deterministic — per R1.5 EC-4).
 *
 * ADR D7 ASYMMETRY (locked): only `createApp` consumes this helper.
 * Worker (`buildDefaultStageExecutor`) is ingest-only — never invokes
 * an LLM, so importing this helper there would be dead code (Rule 11
 * YAGNI). Worker stays at `selectEmbedder` only.
 *
 * Per plan ADR D6 the helper is ≤ 30 LoC pure selection — no logging,
 * no side-effects. Callers add observability at their own layer.
 */
import {
  createOpenAILlmProvider,
  createStubLlmProvider,
} from '@usetheo/rag/llm-providers';
import type { LlmProvider } from '@usetheo/rag/llm-providers';

export interface SelectLlmProviderOptions {
  /** Explicit LlmProvider injection (test seam). Wins over env-based pick. */
  readonly explicit?: LlmProvider;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

export function selectLlmProvider(opts: SelectLlmProviderOptions = {}): LlmProvider {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  const apiKey = env['OPENAI_API_KEY'] ?? '';
  return apiKey.length > 0
    ? createOpenAILlmProvider({ apiKey })
    : createStubLlmProvider();
}
