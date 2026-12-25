import { describe, expect, it } from 'vitest';

import { measuredClient, renderCalls, type ModelCall } from '../../../eval/measured-client.js';

const usage = {
  prompt_tokens: 100,
  completion_tokens: 40,
  prompt_tokens_details: { cached_tokens: 60 },
  completion_tokens_details: { reasoning_tokens: 30 },
};

function clientOf(reply: unknown): { seen: Record<string, unknown>[]; chat: { completions: { create: (p: Record<string, unknown>) => Promise<unknown> } } } {
  const seen: Record<string, unknown>[] = [];
  return { seen, chat: { completions: { create: (p) => { seen.push(p); return Promise.resolve(reply); } } } };
}

describe('measuredClient', () => {
  it('returns the reply and writes down its tokens', async () => {
    const calls: ModelCall[] = [];
    const reply = { usage };
    expect(await measuredClient(clientOf(reply), calls).chat.completions.create({ model: 'm' })).toBe(reply);
    expect(calls).toEqual([{ ms: expect.any(Number) as number, input: 100, cached: 60, output: 40, reasoning: 30 }]);
  });

  it('counts zero when the reply has no usage', async () => {
    const calls: ModelCall[] = [];
    await measuredClient(clientOf({}), calls).chat.completions.create({});
    expect(calls[0]).toMatchObject({ input: 0, output: 0, reasoning: 0 });
  });

  it('sends the reasoning effort only when there is one', async () => {
    const inner = clientOf({ usage });
    await measuredClient(inner, [], 'low').chat.completions.create({ model: 'm' });
    await measuredClient(inner, []).chat.completions.create({ model: 'm' });
    expect(inner.seen).toEqual([{ model: 'm', reasoning_effort: 'low' }, { model: 'm' }]);
  });
});

describe('renderCalls', () => {
  it('shows the median, the 95th percentile and the average tokens', () => {
    const calls = Array.from({ length: 20 }, (_, i) => ({ ms: (i + 1) * 100, input: 10, cached: 0, output: 4, reasoning: 2 }));
    expect(renderCalls({ answers: calls, judge: [] })).toContain('| answers | 20 | 1000 | 1900 | 10 | 0 | 4 | 2 |\n');
  });
});
