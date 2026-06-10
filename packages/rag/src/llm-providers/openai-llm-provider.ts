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

import OpenAI from 'openai';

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
      create: (params: Record<string, unknown>) => Promise<unknown>;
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

export function createOpenAILlmProvider(
  opts: OpenAILlmProviderOptions,
): LlmProvider {
  if (!opts.apiKey || typeof opts.apiKey !== 'string') {
    throw new LlmProviderError('apiKey is required', null, {
      provided: typeof opts.apiKey,
    });
  }

  const client: OpenAIChatClient =
    opts.client ??
    (new OpenAI({
      apiKey: opts.apiKey,
      ...(opts.organizationId && { organization: opts.organizationId }),
      ...(opts.baseURL && { baseURL: opts.baseURL }),
    }) as unknown as OpenAIChatClient);

  const defaultModel = opts.model ?? MODEL_DEFAULT;

  return {
    async generate(messages: Message[], callOpts?: GenerateOptions): Promise<LlmResponse> {
      const model = callOpts?.model ?? defaultModel;
      try {
        const result = await executeWithBackoff(async () => {
          const params: Record<string, unknown> = {
            model,
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
          };
          if (callOpts?.temperature !== undefined) {
            params['temperature'] = callOpts.temperature;
          }
          if (callOpts?.maxTokens !== undefined) {
            params['max_completion_tokens'] = callOpts.maxTokens;
          }
          if (callOpts?.signal !== undefined) {
            params['signal'] = callOpts.signal;
          }
          const raw = await client.chat.completions.create(params);
          return raw as OpenAIChatCompletion;
        });

        const choice = result.choices[0];
        if (!choice) {
          throw new LlmProviderError('OpenAI returned zero choices', null, {
            id: result.id,
            model,
          });
        }

        // EC-5 absorbed: defensive partial-usage coercion
        const usage = (() => {
          const u = result.usage;
          if (
            !u ||
            u.prompt_tokens == null ||
            u.completion_tokens == null ||
            u.total_tokens == null
          ) {
            return undefined;
          }
          return {
            promptTokens: u.prompt_tokens,
            completionTokens: u.completion_tokens,
            totalTokens: u.total_tokens,
          };
        })();

        return {
          // EC-6 absorbed: null content → '' coercion (tool_calls path)
          text: choice.message.content ?? '',
          finishReason: choice.finish_reason,
          ...(usage !== undefined && { usage }),
          raw: result,
        };
      } catch (e) {
        // AbortError propagates unwrapped (EC-4 R1.3 pattern from executeWithBackoff)
        if (e instanceof Error && e.name === 'AbortError') throw e;
        if (e instanceof LlmProviderError) throw e;
        throw new LlmProviderError('OpenAI completion failed', e, { model });
      }
    },

    // R3.3: streaming via OpenAI SDK stream API
    async *generateStream(messages: Message[], callOpts?: GenerateOptions): AsyncIterable<LlmDelta> {
      const model = callOpts?.model ?? defaultModel;
      try {
        const params: Record<string, unknown> = {
          model,
          messages: messages.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
        };
        if (callOpts?.temperature !== undefined) params['temperature'] = callOpts.temperature;
        if (callOpts?.maxTokens !== undefined) params['max_completion_tokens'] = callOpts.maxTokens;

        const stream = await client.chat.completions.create(params);

        // OpenAI SDK returns an async iterable of chunk objects when stream: true
        for await (const chunk of stream as AsyncIterable<{
          choices: Array<{ delta: { content?: string | null }; finish_reason: string | null }>;
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
        }>) {
          const choice = chunk.choices[0];
          if (choice === undefined) continue;

          const text = choice.delta.content ?? '';
          const finishReason = choice.finish_reason as LlmResponse['finishReason'] | null;

          if (finishReason !== null) {
            const usage = chunk.usage != null
              ? { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens, totalTokens: chunk.usage.total_tokens }
              : undefined;
            yield { text, finishReason, usage };
          } else if (text !== '') {
            yield { text };
          }
        }
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw e;
        if (e instanceof LlmProviderError) throw e;
        throw new LlmProviderError('OpenAI streaming failed', e, { model });
      }
    },
  };
}
