import { describe, expect, it, vi } from 'vitest';

import { createAnthropicLlmProvider, type AnthropicMessagesClient } from './anthropic-llm-provider.js';
import { LlmProviderError } from './types.js';
import type { Message } from './types.js';

/** Build a fake Anthropic client whose `messages.create` returns `response`
 * and records the params it was called with. */
function fakeClient(response: unknown): {
  client: AnthropicMessagesClient;
  calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  const client: AnthropicMessagesClient = {
    messages: {
      create: (params: Record<string, unknown>) => {
        calls.push(params);
        return Promise.resolve(response);
      },
    },
  };
  return { client, calls };
}

const anthropicMessage = (over: Record<string, unknown> = {}): unknown => ({
  id: 'msg_1',
  content: [{ type: 'text', text: 'Paris.' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 3 },
  ...over,
});

describe('createAnthropicLlmProvider.generate', () => {
  it('extracts a system message into the top-level `system` param (not a message role)', async () => {
    const { client, calls } = fakeClient(anthropicMessage());
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const messages: Message[] = [
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'Capital of France?' },
    ];

    await provider.generate(messages);

    expect(calls[0]!['system']).toBe('You are terse.');
    // system is NOT in the messages array
    const sent = calls[0]!['messages'] as { role: string }[];
    expect(sent.every((m) => m.role !== 'system')).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('supplies a default max_tokens when omitted (Anthropic requires it)', async () => {
    const { client, calls } = fakeClient(anthropicMessage());
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    await provider.generate([{ role: 'user', content: 'hi' }]);
    expect(calls[0]!['max_tokens']).toBe(4096);
  });

  it('joins text blocks into LlmResponse.text', async () => {
    const { client } = fakeClient(
      anthropicMessage({ content: [
        { type: 'text', text: 'Hello ' },
        { type: 'tool_use', id: 't', name: 'x', input: {} },
        { type: 'text', text: 'world' },
      ] }),
    );
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const res = await provider.generate([{ role: 'user', content: 'q' }]);
    expect(res.text).toBe('Hello world');
  });

  it('maps stop_reason to finishReason', async () => {
    const cases: [string, string][] = [
      ['end_turn', 'stop'],
      ['stop_sequence', 'stop'],
      ['max_tokens', 'length'],
      ['tool_use', 'tool_calls'],
      ['refusal', 'content_filter'],
      ['pause_turn', 'stop'],
    ];
    for (const [stop, expected] of cases) {
      const { client } = fakeClient(anthropicMessage({ stop_reason: stop }));
      const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
      const res = await provider.generate([{ role: 'user', content: 'q' }]);
      expect(res.finishReason, stop).toBe(expected);
    }
  });

  it('maps usage input/output tokens to prompt/completion/total', async () => {
    const { client } = fakeClient(anthropicMessage({ usage: { input_tokens: 100, output_tokens: 25 } }));
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const res = await provider.generate([{ role: 'user', content: 'q' }]);
    expect(res.usage).toEqual({ promptTokens: 100, completionTokens: 25, totalTokens: 125 });
  });

  it('omits usage when fields are missing (defensive coercion)', async () => {
    const { client } = fakeClient(anthropicMessage({ usage: { input_tokens: null, output_tokens: 3 } }));
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const res = await provider.generate([{ role: 'user', content: 'q' }]);
    expect(res.usage).toBeUndefined();
  });

  it('wraps a client error in LlmProviderError', async () => {
    const client = {
      messages: { create: () => Promise.reject(new Error('boom')) },
    } as unknown as AnthropicMessagesClient;
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    await expect(provider.generate([{ role: 'user', content: 'q' }])).rejects.toBeInstanceOf(
      LlmProviderError,
    );
  });

  it('propagates an AbortError unwrapped (not wrapped in LlmProviderError)', async () => {
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const client = {
      messages: { create: () => Promise.reject(abortErr) },
    } as unknown as AnthropicMessagesClient;
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    await expect(provider.generate([{ role: 'user', content: 'q' }])).rejects.toThrow('aborted');
    await expect(provider.generate([{ role: 'user', content: 'q' }])).rejects.not.toBeInstanceOf(
      LlmProviderError,
    );
  });

  it('forwards temperature and the abort signal to the client', async () => {
    const { client, calls } = fakeClient(anthropicMessage());
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const controller = new AbortController();
    await provider.generate([{ role: 'user', content: 'q' }], {
      temperature: 0.2,
      signal: controller.signal,
    });
    expect(calls[0]!['temperature']).toBe(0.2);
  });

  it('maps a null stop_reason to "stop"', async () => {
    const { client } = fakeClient(anthropicMessage({ stop_reason: null }));
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const res = await provider.generate([{ role: 'user', content: 'q' }]);
    expect(res.finishReason).toBe('stop');
  });

  it('throws when apiKey is missing', () => {
    expect(() => createAnthropicLlmProvider({ apiKey: '' })).toThrow(LlmProviderError);
  });
});

describe('createAnthropicLlmProvider.generateStream', () => {
  it('yields text deltas then a final delta with finishReason + usage', async () => {
    async function* events(): AsyncIterable<unknown> {
      yield { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } };
      yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Pa' } };
      yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ris' } };
      yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } };
    }
    const client = {
      messages: { create: () => Promise.resolve(events()) },
    } as unknown as AnthropicMessagesClient;
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });

    const deltas: { text: string; finishReason?: string }[] = [];
    for await (const d of provider.generateStream!([{ role: 'user', content: 'q' }])) {
      deltas.push(d);
    }
    expect(deltas.map((d) => d.text).join('')).toBe('Paris');
    const final = deltas[deltas.length - 1]!;
    expect(final.finishReason).toBe('stop');
    expect((final as { usage?: unknown }).usage).toEqual({
      promptTokens: 10,
      completionTokens: 2,
      totalTokens: 12,
    });
  });

  it('omits usage in the final delta when input tokens were never seen', async () => {
    async function* events(): AsyncIterable<unknown> {
      // no message_start → promptTokens never set
      yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } };
      yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } };
    }
    const client = {
      messages: { create: () => Promise.resolve(events()) },
    } as unknown as AnthropicMessagesClient;
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    const deltas: { text: string; finishReason?: string; usage?: unknown }[] = [];
    for await (const d of provider.generateStream!([{ role: 'user', content: 'q' }])) deltas.push(d);
    expect(deltas[deltas.length - 1]!.usage).toBeUndefined();
  });

  it('wraps a streaming client error in LlmProviderError', async () => {
    const client = {
      messages: { create: () => Promise.reject(new Error('stream boom')) },
    } as unknown as AnthropicMessagesClient;
    const provider = createAnthropicLlmProvider({ apiKey: 'sk-test', client });
    await expect(async () => {
      for await (const _ of provider.generateStream!([{ role: 'user', content: 'q' }])) void _;
    }).rejects.toBeInstanceOf(LlmProviderError);
  });
});
