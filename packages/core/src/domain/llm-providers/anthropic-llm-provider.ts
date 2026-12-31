/**
 * Production Anthropic LlmProvider — Messages API via `@anthropic-ai/sdk` v0.105.0.
 *
 * Mirrors `openai-llm-provider.ts` (factory + injected-client test seam +
 * domain-error wrapping + circuit-breaker routing). The Anthropic Messages
 * API diverges structurally from OpenAI chat completions (M7 blueprint Q1):
 *  - `system` is a TOP-LEVEL param, not a message role → extracted here.
 *  - `max_tokens` is REQUIRED → defaulted to 4096 when the caller omits it.
 *  - the response is `content: ContentBlock[]` → text blocks are joined.
 *  - `stop_reason` enum differs → mapped to our `finishReason`.
 *  - usage uses `input_tokens` / `output_tokens` → mapped to prompt/completion.
 *
 * EC-3 (system extraction + required max_tokens) + EC-5 (defensive partial
 * usage coercion, openai-adapter precedent) absorbed. Streaming maps the
 * documented `content_block_delta` (text_delta) + `message_delta`
 * (stop_reason + output_tokens) events.
 */

import { BreakerOpenError, PASS_THROUGH_BREAKER, UNKNOWN_WORKSPACE } from '../resilience/index.js';
import type { BreakerRegistry } from '../resilience/index.js';

import { LlmProviderError } from './types.js';
import type { GenerateOptions, LlmDelta, LlmProvider, LlmResponse, Message } from './types.js';

/** Minimum shape of the injected Anthropic client — narrows the SDK surface
 * to the single method we consume. Tests implement this directly; production
 * passes a real `Anthropic` instance. */
export interface AnthropicMessagesClient {
  messages: {
    create: (
      params: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => Promise<unknown>;
  };
}

export interface AnthropicLlmProviderOptions {
  apiKey: string;
  /** Default model — overridable per-call via `GenerateOptions.model`. */
  model?: string;
  baseURL?: string;
  /** Dependency-injection for testing — bypasses default client construction. */
  client?: AnthropicMessagesClient;
  /**
   * v9-M3 T3.1 (ADR D2/D3) — OPTIONAL circuit-breaker registry, identical in shape to
   * the OpenAI chat provider's. A REGISTRY, not a resolved breaker: the tenant is only
   * knowable per call. Absent → pass-through, so `packages/core` stays free of any
   * breaker implementation and every existing test runs with no resilience stub.
   */
  breakers?: BreakerRegistry;
}

export const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5';
/** Models up to Claude 4.6. Later ones answer 400 to a `temperature` that is not the default. */
const TAKES_TEMPERATURE = /^claude-(3|(opus|sonnet|haiku)-4(-[0-6])?(-\d{8})?$)/;
/** Anthropic requires `max_tokens`; default when the caller omits it. */
const MAX_TOKENS_DEFAULT = 4096;

interface AnthropicTextBlock {
  type: string;
  text?: string;
}
interface AnthropicMessage {
  id: string;
  content: AnthropicTextBlock[];
  stop_reason: string | null;
  usage?: { input_tokens?: number | null; output_tokens?: number | null };
}

/** Map Anthropic `stop_reason` → our `finishReason` (blueprint Q1). */
function mapStopReason(stop: string | null): LlmResponse['finishReason'] {
  switch (stop) {
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    // end_turn / stop_sequence / pause_turn / null → stop
    default:
      return 'stop';
  }
}

/** Map Anthropic usage → our prompt/completion/total. Omits when incomplete. */
function mapUsage(u: AnthropicMessage['usage']): LlmResponse['usage'] {
  if (!u || u.input_tokens == null || u.output_tokens == null) return undefined;
  return {
    promptTokens: u.input_tokens,
    completionTokens: u.output_tokens,
    totalTokens: u.input_tokens + u.output_tokens,
  };
}

/** Split our `Message[]` into the Anthropic top-level `system` (concatenated)
 * and the remaining user/assistant messages. */
function extractSystem(messages: Message[]): { system: string | undefined; rest: Message[] } {
  const systemParts: string[] = [];
  const rest: Message[] = [];
  for (const m of messages) {
    if (m.role === 'system') systemParts.push(m.content);
    else rest.push(m);
  }
  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    rest,
  };
}

function buildParams(
  model: string,
  messages: Message[],
  callOpts: GenerateOptions | undefined,
  stream: boolean,
): Record<string, unknown> {
  const { system, rest } = extractSystem(messages);
  const params: Record<string, unknown> = {
    model,
    max_tokens: callOpts?.maxTokens ?? MAX_TOKENS_DEFAULT,
    messages: rest.map((m) => ({ role: m.role, content: m.content })),
  };
  if (system !== undefined) params['system'] = system;
  if (callOpts?.temperature !== undefined && TAKES_TEMPERATURE.test(model)) params['temperature'] = callOpts.temperature;
  if (stream) params['stream'] = true;
  return params;
}

/** v9-M3 T3.1: the signal comes from the breaker, which composes the caller's
 * cancellation with its own. With no breaker injected it IS the caller's signal. */
function buildRequestOptions(signal: AbortSignal): { signal: AbortSignal } {
  return { signal };
}

function wrapLlmError(e: unknown, context: string, model: string): never {
  if (e instanceof Error && e.name === 'AbortError') throw e;
  if (e instanceof LlmProviderError) throw e;
  // v9-M3 T3.1: a SHED call was never sent. Wrapping it as "Anthropic completion
  // failed" would blame a provider we deliberately did not contact.
  if (e instanceof BreakerOpenError) throw e;
  throw new LlmProviderError(context, e, { model });
}

export function createAnthropicLlmProvider(opts: AnthropicLlmProviderOptions): LlmProvider {
  if (!opts.apiKey || typeof opts.apiKey !== 'string') {
    throw new LlmProviderError('apiKey is required', null, { provided: typeof opts.apiKey });
  }

  let client = opts.client;
  const ensureClient = async (): Promise<AnthropicMessagesClient> => {
    if (client !== undefined) return client;
    // Lazy import — @anthropic-ai/sdk is an optionalDependency (like openai).
    const mod = await import('@anthropic-ai/sdk');
    const Anthropic = mod.default;
    client = new Anthropic({
      apiKey: opts.apiKey,
      ...(opts.baseURL !== undefined ? { baseURL: opts.baseURL } : {}),
    }) as unknown as AnthropicMessagesClient;
    return client;
  };

  const defaultModel = opts.model ?? ANTHROPIC_DEFAULT_MODEL;

  return {
    async generate(messages: Message[], callOpts?: GenerateOptions): Promise<LlmResponse> {
      const model = callOpts?.model ?? defaultModel;
      // v9-M3 T3.1 (EC-1) — resolve the circuit PER CALL from the tenant.
      const guarded =
        opts.breakers?.for('anthropic', callOpts?.workspaceId ?? UNKNOWN_WORKSPACE) ??
        PASS_THROUGH_BREAKER;
      try {
        // ADR D5 applied after the per-SDK audit: `executeWithBackoff` is GONE from
        // this call site. `@anthropic-ai/sdk@0.105.0` retries 2× by default and its
        // policy is strictly broader than the 72-LoC helper's — it honours
        // `retry-after` and `retry-after-ms`, filters on 408/409/429/5xx, and obeys the
        // `x-should-retry` server override (`client.js:688-722`). Its one weakness,
        // an UNCAPPED `Retry-After` (`:735-741`, "just do what it says"), is bounded by
        // T0.2's absolute request deadline. Audited and NOT assumed: idempotency-key
        // generation here is gated on `idempotencyHeader && method !== 'get'`
        // (`client.js:806`), NOT on `maxRetries > 0` — the stripe-node hazard the plan
        // warned about does not apply to this SDK.
        const result = (await guarded.execute(async (signal) => {
          const c = await ensureClient();
          return c.messages.create(buildParams(model, messages, callOpts, false), buildRequestOptions(signal));
        }, callOpts?.signal)) as AnthropicMessage;

        const text = result.content
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text ?? '')
          .join('');
        const usage = mapUsage(result.usage);
        return {
          text,
          finishReason: mapStopReason(result.stop_reason),
          ...(usage !== undefined ? { usage } : {}),
          raw: result,
        };
      } catch (e) {
        wrapLlmError(e, 'Anthropic completion failed', model);
      }
    },

    async *generateStream(messages: Message[], callOpts?: GenerateOptions): AsyncIterable<LlmDelta> {
      const model = callOpts?.model ?? defaultModel;
      try {
        const c = await ensureClient();
        // v9-M3 T3.1 — the STREAMING path is deliberately NOT guarded, for the same
        // reason as the OpenAI chat provider: a stream's success is only knowable at
        // the end, so `execute` cannot render a verdict it does not have.
        const stream = (await c.messages.create(
          buildParams(model, messages, callOpts, true),
          buildRequestOptions(callOpts?.signal ?? new AbortController().signal),
        )) as AsyncIterable<{
          type: string;
          delta?: { type?: string; text?: string; stop_reason?: string | null };
          message?: { usage?: { input_tokens?: number | null } };
          usage?: { output_tokens?: number | null };
        }>;

        let promptTokens: number | undefined;
        for await (const ev of stream) {
          if (ev.type === 'message_start') {
            promptTokens = ev.message?.usage?.input_tokens ?? undefined;
          } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
            const text = ev.delta.text ?? '';
            if (text !== '') yield { text };
          } else if (ev.type === 'message_delta') {
            const completionTokens = ev.usage?.output_tokens ?? undefined;
            const usage =
              promptTokens !== undefined && completionTokens !== undefined
                ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
                : undefined;
            yield {
              text: '',
              finishReason: mapStopReason(ev.delta?.stop_reason ?? null),
              ...(usage !== undefined ? { usage } : {}),
            };
          }
        }
      } catch (e) {
        wrapLlmError(e, 'Anthropic streaming failed', model);
      }
    },
  };
}
