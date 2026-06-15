import { describe, expect, it, vi } from 'vitest';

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
