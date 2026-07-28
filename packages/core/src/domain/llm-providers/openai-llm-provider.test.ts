import { describe, expect, it, vi } from 'vitest';

import {
  BreakerOpenError,
  UNKNOWN_WORKSPACE,
  type BreakerRegistry,
  type CircuitBreaker,
} from '../resilience/index.js';

import { createOpenAILlmProvider, type OpenAIChatClient } from './openai-llm-provider.js';
import { LlmProviderError } from './types.js';

interface FakeOpenAIClient {
  chat: {
    completions: {
      create: ReturnType<typeof vi.fn>;
    };
  };
}

function makeFakeClient(
  createImpl: (params: Record<string, unknown>) => unknown,
): FakeOpenAIClient {
  return {
    chat: {
      completions: {
        create: vi.fn(createImpl) as ReturnType<typeof vi.fn>,
      },
    },
  };
}

function okResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'chatcmpl-test',
    choices: [
      {
        finish_reason: 'stop',
        index: 0,
        message: { role: 'assistant', content: 'hello world', refusal: null },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    ...overrides,
  };
}

describe('createOpenAILlmProvider (R1.5 T1.3)', () => {
  it('constructor_requires_apiKey', () => {
    expect(() => createOpenAILlmProvider({ apiKey: '' })).toThrow(LlmProviderError);
    expect(() => createOpenAILlmProvider({ apiKey: undefined as unknown as string })).toThrow(
      LlmProviderError,
    );
  });

  it('constructor_accepts_DI_client', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    expect(r.text).toBe('hello world');
    expect(client.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  it('generate_maps_messages_to_openai_format', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await p.generate([
      { role: 'system', content: 'you are helpful' },
      { role: 'user', content: 'hi' },
    ]);
    const args = client.chat.completions.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args['messages']).toEqual([
      { role: 'system', content: 'you are helpful' },
      { role: 'user', content: 'hi' },
    ]);
  });

  it('generate_uses_default_model_gpt_4o_mini', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await p.generate([{ role: 'user', content: 'x' }]);
    const args = client.chat.completions.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args['model']).toBe('gpt-4o-mini');
  });

  it('generate_propagates_AbortError_unwrapped', async () => {
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const client = makeFakeClient(() => {
      throw abortErr;
    });
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await expect(
      p.generate([{ role: 'user', content: 'x' }]),
    ).rejects.toBe(abortErr);
  });

  it('generate_wraps_upstream_error_in_LlmProviderError', async () => {
    const upstreamErr = Object.assign(new Error('rate limited'), { name: 'RateLimitError' });
    const client = makeFakeClient(() => {
      throw upstreamErr;
    });
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await expect(
      p.generate([{ role: 'user', content: 'x' }]),
    ).rejects.toBeInstanceOf(LlmProviderError);
  });

  it('generate_returns_LlmResponse_with_finishReason_and_usage', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    expect(r.text).toBe('hello world');
    expect(r.finishReason).toBe('stop');
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(r.raw).toBeDefined();
  });

  it('generate_handles_zero_choices_throws_LlmProviderError', async () => {
    const client = makeFakeClient(() => ({ id: 'x', choices: [], usage: undefined }));
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await expect(
      p.generate([{ role: 'user', content: 'x' }]),
    ).rejects.toBeInstanceOf(LlmProviderError);
  });

  it('generate_passes_temperature_and_max_completion_tokens', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    await p.generate([{ role: 'user', content: 'x' }], {
      temperature: 0.3,
      maxTokens: 256,
    });
    const args = client.chat.completions.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args['temperature']).toBe(0.3);
    expect(args['max_completion_tokens']).toBe(256);
  });

  it('generate_uses_call_opts_model_override', async () => {
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      model: 'gpt-4o',
      client: client as unknown as OpenAIChatClient,
    });
    await p.generate([{ role: 'user', content: 'x' }], { model: 'override-model' });
    const args = client.chat.completions.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args['model']).toBe('override-model');
  });

  it('EC-5: generate_handles_partial_usage_object', async () => {
    const client = makeFakeClient(() =>
      okResponse({
        usage: { prompt_tokens: 100, completion_tokens: null, total_tokens: 100 },
      }),
    );
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    // EC-5 absorbed: defensive coercion — usage omitted when any field is null
    expect(r.usage).toBeUndefined();
  });

  it('generate_forwards_AbortSignal_in_request_options_not_body', async () => {
    // Regression for code review #15: the AbortSignal must reach the OpenAI
    // SDK request *options* (2nd arg of create) so the HTTP call is actually
    // cancellable. Placing it in the request *body* (1st arg) makes the SDK
    // ignore it — abort/timeout silently no-op.
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    const controller = new AbortController();
    await p.generate([{ role: 'user', content: 'x' }], { signal: controller.signal });

    const call = client.chat.completions.create.mock.calls[0];
    const body = call?.[0] as Record<string, unknown>;
    const options = call?.[1] as Record<string, unknown> | undefined;
    // signal must NOT be serialized into the request body
    expect(body['signal']).toBeUndefined();
    // signal must be forwarded as a request option
    expect(options?.['signal']).toBe(controller.signal);
  });

  it('EC-6: generate_handles_null_content_with_tool_calls_path', async () => {
    const client = makeFakeClient(() =>
      okResponse({
        choices: [
          {
            finish_reason: 'tool_calls',
            index: 0,
            message: { role: 'assistant', content: null, refusal: null },
          },
        ],
      }),
    );
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    // EC-6 absorbed: content === null coerced to '' intentionally
    // (R1.5 doesn't expose tool_calls; downstream answer.ts handles
    // empty text → empty citations naturally)
    expect(r.text).toBe('');
    expect(r.finishReason).toBe('tool_calls');
  });
});

/**
 * v9-M3 T2.2 — the OpenAI chat provider routed through the circuit-breaker port.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T2.2
 *
 * These are the provider-level half of the Goal metric. The end-to-end half lives at
 * `packages/api/tests/integration/resilience/breaker-openai.test.ts`, because a breaker
 * that only works in a unit test has not shed a single real call.
 */
describe('createOpenAILlmProvider — circuit breaker wiring (v9-M3 T2.2)', () => {
  /** A registry spy: records every key resolved and lends a breaker the test controls. */
  function spyRegistry(breaker: CircuitBreaker): {
    registry: BreakerRegistry;
    keys: [string, string][];
  } {
    const keys: [string, string][] = [];
    return {
      keys,
      registry: {
        for(provider: string, workspaceId: string): CircuitBreaker {
          keys.push([provider, workspaceId]);
          return breaker;
        },
      },
    };
  }

  /** A breaker that guards nothing but counts how often it was asked to. */
  function countingBreaker(): { breaker: CircuitBreaker; calls: number } {
    const state = {
      calls: 0,
      breaker: {
        state: 'closed' as const,
        execute<T>(fn: (s: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
          state.calls += 1;
          return fn(signal ?? new AbortController().signal);
        },
      },
    };
    return state;
  }

  it('test_openai_provider_routes_the_call_through_the_injected_resilience_wrapper', async () => {
    const guard = countingBreaker();
    const { registry } = spyRegistry(guard.breaker);
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
      breakers: registry,
    });

    await p.generate([{ role: 'user', content: 'x' }]);

    expect(guard.calls).toBe(1);
    expect(client.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  it('test_openai_provider_resolves_the_breaker_key_per_call_from_workspace_id', async () => {
    // EC-1. The provider is constructed ONCE at the composition root, so a resolved
    // breaker injected at wiring time would silently degrade the per-tenant circuit
    // (ADR D2) into the global one D2 explicitly rejects — and it would compile.
    const guard = countingBreaker();
    const { registry, keys } = spyRegistry(guard.breaker);
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
      breakers: registry,
    });

    await p.generate([{ role: 'user', content: 'x' }], { workspaceId: 'ws_1' });
    await p.generate([{ role: 'user', content: 'x' }], { workspaceId: 'ws_2' });

    expect(keys).toEqual([
      ['openai', 'ws_1'],
      ['openai', 'ws_2'],
    ]);
  });

  it('test_openai_provider_falls_back_to_a_single_shared_key_when_workspace_is_absent', async () => {
    // ONE shared circuit for untenanted traffic — never a per-call throwaway, which
    // could never accumulate enough failures to open.
    const guard = countingBreaker();
    const { registry, keys } = spyRegistry(guard.breaker);
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
      breakers: registry,
    });

    await p.generate([{ role: 'user', content: 'x' }]);

    expect(keys).toEqual([['openai', UNKNOWN_WORKSPACE]]);
  });

  it('test_openai_provider_defaults_to_pass_through_when_no_wrapper_is_injected', async () => {
    // What keeps `packages/core` free of any knowledge of `cockatiel`: every existing
    // core test runs unchanged, with no breaker and no telemetry stub.
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });

    const r = await p.generate([{ role: 'user', content: 'x' }]);

    expect(r.text).toBe('hello world');
    expect(client.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  it('test_openai_provider_makes_at_most_the_declared_upstream_attempts', async () => {
    // ADR D5 applied. BEFORE this task the provider wrapped the SDK call in
    // `executeWithBackoff` (3 attempts) on top of the SDK's own 3 (`maxRetries: 2`) =
    // NINE upstream calls per logical /v1/answers request. The layer this file owns is
    // now exactly ONE attempt; the vendor SDK's 3 is the only remaining multiplier, and
    // it is measured directly in `attempt-budget.test.ts` (T3.2) against a real client.
    const client = makeFakeClient(() => {
      throw Object.assign(new Error('brownout'), { status: 503 });
    });
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
    });

    await expect(p.generate([{ role: 'user', content: 'x' }])).rejects.toBeInstanceOf(
      LlmProviderError,
    );

    expect(client.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  it('test_openai_provider_propagates_the_deadline_signal_to_the_sdk', async () => {
    // The signal must survive the new breaker layer: it is handed DOWN by the breaker
    // (so a breaker that composes its own cancellation still reaches the vendor) and
    // must arrive in the SDK request options, never the body.
    const guard = countingBreaker();
    const { registry } = spyRegistry(guard.breaker);
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
      breakers: registry,
    });
    const ac = new AbortController();

    await p.generate([{ role: 'user', content: 'x' }], { signal: ac.signal });

    const call = client.chat.completions.create.mock.calls[0];
    expect((call?.[0] as Record<string, unknown>)['signal']).toBeUndefined();
    expect((call?.[1] as { signal?: AbortSignal } | undefined)?.signal).toBe(ac.signal);
  });

  it('a shed call surfaces the TYPED breaker error, never wrapped as a provider failure', async () => {
    // `error-handling.md § 2`. "We declined to ask" and "the provider failed" call for
    // different reactions from the caller (back off vs retry), and different HTTP codes
    // at the boundary. Wrapping the first in `LlmProviderError` erases that distinction.
    const openBreaker: CircuitBreaker = {
      state: 'open',
      execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('openai', 'open')),
    };
    const { registry } = spyRegistry(openBreaker);
    const client = makeFakeClient(() => okResponse());
    const p = createOpenAILlmProvider({
      apiKey: 'sk-test',
      client: client as unknown as OpenAIChatClient,
      breakers: registry,
    });

    await expect(p.generate([{ role: 'user', content: 'x' }])).rejects.toBeInstanceOf(
      BreakerOpenError,
    );
    // The load-shedding assertion at provider level: the vendor was never contacted.
    expect(client.chat.completions.create).not.toHaveBeenCalled();
  });
});
