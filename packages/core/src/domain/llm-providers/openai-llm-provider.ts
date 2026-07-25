/**
 * Production OpenAI LlmProvider — chat completions via openai SDK v6.41.0.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T1.3 + blueprint Q7 (snapshot
 * 9cc0f63...c867f2.md) + ADRs D2 + D4 + D5.
 *
 * ADR D5 (Rule 11 deferral): this file imports `executeWithBackoff` from
 * `src/embedders/_internal/execute-with-backoff.ts` cross-domain. Strictly,
 * `_internal/` is owned by its parent domain dir. Per Rule 11 YAGNI, we
 * defer the extraction to `src/_shared/_internal/` until R1.6 introduces
 * the 3rd consumer (likely `createAnthropicLlmProvider`). At that point
 * Rule of 3 triggers the move + single-PR migration of both call sites.
 * The function is dep-free (no embedder-specific code referenced; pure
 * retry-with-jitter + AbortSignal handling).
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
import { executeWithBackoff } from '../embedders/_internal/execute-with-backoff.js';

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
}

const MODEL_DEFAULT = 'gpt-4o-mini';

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
 * AbortSignal so the underlying HTTP call is actually cancellable. */
function buildRequestOptions(
  callOpts?: GenerateOptions,
): { signal?: AbortSignal } | undefined {
  if (callOpts?.signal === undefined) return undefined;
  return { signal: callOpts.signal };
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

  const defaultModel = opts.model ?? MODEL_DEFAULT;

  return {
    async generate(messages: Message[], callOpts?: GenerateOptions): Promise<LlmResponse> {
      const model = callOpts?.model ?? defaultModel;
      try {
        const result = await executeWithBackoff(async () => {
          const openai = await ensureClient();
          const raw = await openai.chat.completions.create(
            buildChatParams(model, messages, callOpts),
            buildRequestOptions(callOpts),
          );
          return raw as OpenAIChatCompletion;
        });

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
        const stream = await openai.chat.completions.create(
          buildChatParams(model, messages, callOpts, true),
          buildRequestOptions(callOpts),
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
