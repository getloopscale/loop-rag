import { describe, expect, it } from 'vitest';

import { createOpenAILlmProvider, type Message } from '../../../src/domain/llm-providers/index.js';

const apiKey = process.env['OPENAI_API_KEY'] ?? '';
const messages: Message[] = [{ role: 'user', content: 'Reply with the single word: pong' }];

/** The default model, asked for real: a model that OpenAI shuts down fails here. */
describe.skipIf(apiKey === '')('the default OpenAI model', () => {
  it('answers in one piece', async () => {
    const reply = await createOpenAILlmProvider({ apiKey }).generate(messages);
    expect(reply.text.toLowerCase()).toContain('pong');
    expect(reply.finishReason).toBe('stop');
  }, 60_000);

  it('answers as a stream', async () => {
    let text = '';
    let finishReason: string | undefined;
    for await (const delta of createOpenAILlmProvider({ apiKey }).generateStream!(messages)) {
      text += delta.text;
      finishReason = delta.finishReason ?? finishReason;
    }
    expect(text.toLowerCase()).toContain('pong');
    expect(finishReason).toBe('stop');
  }, 60_000);
});
