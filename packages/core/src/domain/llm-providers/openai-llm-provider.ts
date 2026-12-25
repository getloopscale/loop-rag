/**
 * Production OpenAI LlmProvider — chat completions via openai SDK v6.41.0.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T1.3 + blueprint Q7 (snapshot
 * 9cc0f63...c867f2.md) + ADRs D2 + D4 + D5.
 *
 * v9-M3 (ADR D5): the cross-domain `executeWithBackoff` import this file used to
 * carry is GONE — with it, so is the in-call retry layer. The vendor SDK's own retry
 * is what remains, bounded by T0.2's absolute request deadline, and the call is routed
 * through the circuit-breaker port (ADR D2/D3).
 *
 * EC-5 absorbed (defensive partial usage coercion): if any `usage.*` field
 * is null/undefined, the entire `usage` is omitted from the LlmResponse.
 *
 * EC-6 absorbed (null content tool_calls path): when finish_reason ===
 * 'tool_calls', `choice.message.content` may be null. We coerce to '' —
 * R1.5 baseline doesn't expose tool_calls; downstream answer.ts handles
 * empty text → empty citations naturally per Goal SMART gate (c).
 *
 * EC-8 absorbed (R1.5.x T2.4 ADR D5 amendment): live smoke for this
 * provider is DEFERRED — the openai SDK auth path + retry semantics are
 * validated by R1.3 live smoke at `tests/integration/embedders/
 * openai-embedder.test.ts` (same client + OPENAI_API_KEY env gating).
 * Unit-test coverage for this provider lives at `src/llm-providers/
 * __tests__/openai-llm-provider.test.ts` (12 tests).
 */

import { OptionalDependencyMissingError, loadOptionalModule } from '../_internal/load-optional-module.js';
import { BreakerOpenError, PASS_THROUGH_BREAKER, UNKNOWN_WORKSPACE } from '../resilience/index.js';
import type { BreakerRegistry } from '../resilience/index.js';

import { LlmProviderError } from './types.js';
import type {
  GenerateOptions,
  LlmDelta,
  LlmProvider,
  LlmResponse,
  Message,
} from './types.js';

/** Minimum shape for the injected OpenAI client — narrows the openai SDK's
 * surface to the single method we consume. Tests can implement this directly
 * via a Vitest mock; production passes a real `OpenAI` instance. */
export interface OpenAIChatClient {
  chat: {
    completions: {
      create: (
        params: Record<string, unknown>,
        options?: { signal?: AbortSignal },
      ) => Promise<unknown>;
    };
  };
}

export interface OpenAILlmProviderOptions {
  apiKey: string;
  /** Default model — overridable per-call via `GenerateOptions.model`. */
  model?: string;
  organizationId?: string;
  baseURL?: string;
  /** Dependency-injection for testing — bypasses the default OpenAI client
   * construction. */
  client?: OpenAIChatClient;
  /** Injection seam for the dynamic `openai` import. Internal — exists so the
   * absent-peer path is testable without uninstalling the package. */
  moduleImporter?: (specifier: string) => Promise<unknown>;
  /**
   * v9-M3 T2.2 (ADR D2/D3, EC-1) — OPTIONAL circuit-breaker registry.
   *
   * A REGISTRY, not a resolved breaker: this provider is built once at the composition
   * root, but the `(provider, workspaceId)` key is only knowable per call. Absent → the
   * pass-through breaker, which is what keeps `packages/core` free of any knowledge of
   * `cockatiel` and lets every existing core test run with no resilience stub at all.
   */
  breakers?: BreakerRegistry;
}

/**
 * It answers and it checks the answers. At its own reasoning effort: with `none` or `low` it
 * answered more of the questions that the documents do not cover. `eval:answers` and `eval:judge`
 * compare models. OpenAI announces the end of a model at
 * https://developers.openai.com/api/docs/deprecations
 */
export const OPENAI_DEFAULT_MODEL = 'gpt-6-luna';

interface OpenAIChoice {
  finish_reason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call';
  index: number;
  message: { role: 'assistant'; content: string | null; refusal: string | null };
}

interface OpenAIChatCompletion {
  id: string;
  choices: OpenAIChoice[];
  usage?: {
    prompt_tokens: number | null;
    completion_tokens: number | null;
    total_tokens: number | null;
  };
}

/** Build the params object for OpenAI chat completions. */
function buildChatParams(
  model: string,
  messages: Message[],
  callOpts?: GenerateOptions,
  stream?: boolean,
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
  };
  if (stream) params['stream'] = true;
  if (callOpts?.temperature !== undefined) params['temperature'] = callOpts.temperature;
  if (callOpts?.maxTokens !== undefined) params['max_completion_tokens'] = callOpts.maxTokens;
  // Code review #15: the AbortSignal does NOT belong in the request body —
  // the OpenAI SDK ignores it there, so abort/timeout silently no-op. It is
  // forwarded via the request options instead (see buildRequestOptions).
  return params;
}

/** Build the SDK request options (2nd arg of `create`). Carries the
 * AbortSignal so the underlying HTTP call is actually cancellable.
 *
 * v9-M3 T2.2: the signal now arrives from the breaker, which composes the caller's
 * cancellation with its own. With no breaker injected it IS the caller's signal, so the
 * `code review #15` regression pin (signal in the request OPTIONS, never the body) holds
 * unchanged. */
function buildRequestOptions(signal: AbortSignal): { signal: AbortSignal } {
  return { signal };
}

/** EC-5: defensive partial-usage coercion. */
function parseUsage(
  u: { prompt_tokens?: number | null; completion_tokens?: number | null; total_tokens?: number | null } | null | undefined,
): LlmResponse['usage'] {
  if (!u || u.prompt_tokens == null || u.completion_tokens == null || u.total_tokens == null) {
    return undefined;
  }
  return { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, totalTokens: u.total_tokens };
}

/** Wrap error with LlmProviderError unless it's AbortError or already typed. */
function wrapLlmError(e: unknown, context: string, model: string): never {
  if (e instanceof Error && e.name === 'AbortError') throw e;
  if (e instanceof LlmProviderError) throw e;
  // v9-M3 T2.2: a SHED call is not a completion failure — the provider was never
  // contacted. Wrapping it would erase the distinction the caller acts on: back off
  // (circuit open) vs retry (provider hiccup), and 429 vs 503 at the HTTP boundary
  // (`error-handling.md § 2` — distinguish failure classes; never mask).
  if (e instanceof BreakerOpenError) throw e;
  // A missing optional peer is a SETUP fault, not a completion failure. Wrapping it as
  // "OpenAI completion failed" would hide the one thing the operator must act on
  // (rules/error-handling.md § 2 — distinguish failure classes; never mask).
  if (e instanceof OptionalDependencyMissingError) throw e;
  throw new LlmProviderError(context, e, { model });
}

export function createOpenAILlmProvider(
  opts: OpenAILlmProviderOptions,
): LlmProvider {
  if (!opts.apiKey || typeof opts.apiKey !== 'string') {
    throw new LlmProviderError('apiKey is required', null, { provided: typeof opts.apiKey });
  }

  // Lazy client (ADR D4): `openai` is an optional peer, so importing this module — or
  // the llm-providers barrel — must never require it. Only a generate/stream call does.
  let client = opts.client;
  const ensureClient = async (): Promise<OpenAIChatClient> => {
    if (client !== undefined) return client;
    const mod = await loadOptionalModule<{ default: new (o: Record<string, unknown>) => unknown }>(
      'openai',
      'OpenAI LLM provider',
      opts.moduleImporter,
    );
    client = new mod.default({
      apiKey: opts.apiKey,
      ...(opts.organizationId && { organization: opts.organizationId }),
      ...(opts.baseURL && { baseURL: opts.baseURL }),
    }) as OpenAIChatClient;
    return client;
  };

  const defaultModel = opts.model ?? OPENAI_DEFAULT_MODEL;

  return {
    async generate(messages: Message[], callOpts?: GenerateOptions): Promise<LlmResponse> {
      const model = callOpts?.model ?? defaultModel;
      // v9-M3 T2.2 (EC-1) — resolve the circuit PER CALL from the tenant. Resolving it
      // once at construction would compile and would silently make every tenant share
      // one circuit, which is the global breaker ADR D2 rejected.
      const guarded =
        opts.breakers?.for('openai', callOpts?.workspaceId ?? UNKNOWN_WORKSPACE) ??
        PASS_THROUGH_BREAKER;
      try {
        // v9-M3 T2.2 (ADR D5) — the outer `executeWithBackoff` is GONE from this call
        // site. It was 3 attempts stacked on the vendor SDK's own 3 = nine upstream
        // calls per logical /v1/answers request. The vendor's retry is kept because it
        // is strictly broader (honours `Retry-After`, filters on status, respects the
        // `x-should-retry` server override — none of which the 72-LoC helper did); its
        // one weakness, an UNCAPPED `Retry-After`, is bounded by T0.2's absolute request
        // deadline rather than re-implemented. Breaker OUTSIDE the retry, so a transient
        // blip costs one breaker failure instead of three.
        const result = await guarded.execute(async (signal) => {
          const openai = await ensureClient();
          const raw = await openai.chat.completions.create(
            buildChatParams(model, messages, callOpts),
            buildRequestOptions(signal),
          );
          return raw as OpenAIChatCompletion;
        }, callOpts?.signal);

        const choice = result.choices[0];
        if (!choice) {
          throw new LlmProviderError('OpenAI returned zero choices', null, { id: result.id, model });
        }

        const usage = parseUsage(result.usage);
        return {
          text: choice.message.content ?? '', // EC-6: null content → '' coercion
          finishReason: choice.finish_reason,
          ...(usage !== undefined ? { usage } : {}),
          raw: result,
        };
      } catch (e) {
        wrapLlmError(e, 'OpenAI completion failed', model);
      }
    },

    async *generateStream(messages: Message[], callOpts?: GenerateOptions): AsyncIterable<LlmDelta> {
      const model = callOpts?.model ?? defaultModel;
      try {
        const openai = await ensureClient();
        // v9-M3 T2.2 — the STREAMING path is deliberately NOT guarded by the breaker.
        // `execute` bounds one promise; a stream's failures arrive across an async
        // iteration whose success is only knowable at the end, so "did this call
        // succeed" has no answer at the moment the breaker would need one. Declaring
        // the gap beats a half-guard that reports a verdict it cannot know. The SSE
        // path keeps its existing cancellation (`answers-stream.ts` AbortController).
        const stream = await openai.chat.completions.create(
          buildChatParams(model, messages, callOpts, true),
          buildRequestOptions(callOpts?.signal ?? new AbortController().signal),
        );

        for await (const chunk of stream as AsyncIterable<{
          choices: { delta: { content?: string | null }; finish_reason: string | null }[];
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
        }>) {
          const choice = chunk.choices[0];
          if (choice === undefined) continue;

          const text = choice.delta.content ?? '';
          const finishReason = choice.finish_reason as LlmResponse['finishReason'] | null;

          if (finishReason !== null) {
            yield { text, finishReason, usage: parseUsage(chunk.usage) };
          } else if (text !== '') {
            yield { text };
          }
        }
      } catch (e) {
        wrapLlmError(e, 'OpenAI streaming failed', model);
      }
    },
  };
}
