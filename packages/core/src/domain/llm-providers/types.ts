/**
 * Public LlmProvider contract for `looprag-core/llm-providers`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1:
 *  - D1 / blueprint D2 — `LlmProvider` is a DIP boundary; pipeline factory
 *    CONSUMES this interface and does NOT own it. Mirrors R1.3 `Embedder`
 *    DIP precedent (`src/embedders/types.ts`).
 *  - Q7 evidence (canonical OpenAI chat completions API, openai SDK v6.41.0
 *    snapshot `9cc0f63...`) — Message + finishReason shape derived from
 *    `ChatCompletionMessage` + `ChatCompletion.Choice.finish_reason`.
 *  - R1.5 baseline narrows `Message.role` to 3 variants (system / user /
 *    assistant); tool / function / developer roles DEFERRED to R1.5.x per
 *    Rule 11 YAGNI.
 */

/** Per-call options for `generate()` — mirrors R1.3 EmbedOptions shape. */
export interface GenerateOptions {
  /** Model identifier (provider-specific). When omitted, provider uses its
   * default (e.g., `gpt-4o-mini` for OpenAI). */
  model?: string;
  /** Sampling temperature [0, 2]. When omitted, provider default applies. */
  temperature?: number;
  /** Maximum completion tokens. Mapped to OpenAI `max_completion_tokens`
   * or equivalent per provider. */
  maxTokens?: number;
  /** Optional AbortSignal — mirrors R1.3 EC-4 absorption pattern. When the
   * signal aborts mid-flight, the underlying client throws AbortError which
   * the provider re-throws UNWRAPPED (no LlmProviderError wrapping). */
  signal?: AbortSignal;
  /** v9-M3 T2.2 (EC-1): the tenant this logical call belongs to. Used ONLY to
   * resolve the `(provider, workspaceId)` circuit-breaker key per call — never
   * sent upstream. OPTIONAL by design, so every existing caller keeps compiling;
   * when absent the provider falls back to one shared `UNKNOWN_WORKSPACE`
   * circuit rather than a per-call throwaway that could never open. */
  workspaceId?: string;
}

/** Chat message — narrowed for R1.5 to 3 role variants. R1.5.x will add
 * tool / function / developer roles when tool-call functionality lands. */
export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** LLM completion response. `finishReason` enum mirrors canonical
 * `ChatCompletion.Choice.finish_reason` from OpenAI SDK v6.41.0
 * (snapshot `9cc0f63...c867f2.md`). */
export interface LlmResponse {
  /** Generated text. Empty string when LLM emits only tool_calls (R1.5
   * baseline doesn't expose tool_calls; EC-6 absorbed). */
  text: string;
  /** Reason the model stopped generating. */
  finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call';
  /** Token accounting — provider may omit if upstream API didn't return usage. */
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** Raw upstream response — escape hatch for advanced consumers (R3.1
   * structured-output extraction may inspect this). */
  raw?: unknown;
}

/** LlmProvider DIP — pipeline factory consumes this interface. Two MVP
 * factories ship per CLAUDE.md #6 resolution: `createStubLlmProvider`
 * (CI/deterministic testing) + `createOpenAILlmProvider` (production
 * via openai SDK v6.41.0). */
/** R3.3: streaming delta emitted by generateStream(). */
export interface LlmDelta {
  /** Incremental text chunk. Empty string on the final delta. */
  text: string;
  /** Present only on the final delta. */
  finishReason?: LlmResponse['finishReason'];
  /** Present only on the final delta (when upstream reports usage). */
  usage?: LlmResponse['usage'];
}

export interface LlmProvider {
  /** Generate a completion from a sequence of chat messages. */
  generate(messages: Message[], opts?: GenerateOptions): Promise<LlmResponse>;
  /** R3.3: streaming generation — yields incremental deltas. Optional;
   * providers that don't support streaming omit this method. */
  generateStream?(messages: Message[], opts?: GenerateOptions): AsyncIterable<LlmDelta>;
  /** Optional cleanup — mirrors R1.3 Embedder.dispose? pattern. Idempotent.
   * Resources INJECTED by caller are NEVER auto-disposed; only resources
   * OWNED by the provider (e.g., default-constructed openai client). */
  dispose?(): void;
}

/** Domain error raised by providers for fail-fast scenarios (Inquebrável
 * Rule 8). Mirrors `LoaderError` + `ChunkerError` + `EmbedderError` +
 * `RetrieverError` shape across the lib. */
export class LlmProviderError extends Error {
  override readonly name = 'LlmProviderError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
