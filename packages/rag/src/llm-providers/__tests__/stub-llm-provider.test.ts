import { describe, expect, it } from 'vitest';

import { createStubLlmProvider } from '../stub-llm-provider.js';
import type { Message } from '../types.js';

describe('createStubLlmProvider (R1.5 T1.2)', () => {
  it('stub_returns_deterministic_response_for_same_input', async () => {
    const p = createStubLlmProvider();
    const msgs: Message[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Question with [abc1234] context' },
    ];
    const r1 = await p.generate(msgs);
    const r2 = await p.generate(msgs);
    const r3 = await p.generate(msgs);
    expect(r1).toEqual(r2);
    expect(r2).toEqual(r3);
  });

  it('stub_echoes_markers_from_prompt_verbatim', async () => {
    const p = createStubLlmProvider();
    const msgs: Message[] = [
      { role: 'user', content: 'Context: [abc1234] foo [defgh56] bar' },
    ];
    const r = await p.generate(msgs);
    expect(r.text).toContain('[abc1234]');
    expect(r.text).toContain('[defgh56]');
  });

  it('stub_response_transformer_override', async () => {
    const p = createStubLlmProvider({
      responseTransformer: (msgs) => `CUSTOM ${msgs.length} messages`,
    });
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    expect(r.text).toBe('CUSTOM 1 messages');
    expect(r.finishReason).toBe('stop');
  });

  it('stub_handles_empty_messages', async () => {
    const p = createStubLlmProvider();
    const r = await p.generate([]);
    expect(r.text).toBe('ANSWER: ');
    expect(r.finishReason).toBe('stop');
  });

  it('stub_no_markers_in_input_returns_ANSWER_empty', async () => {
    const p = createStubLlmProvider();
    const r = await p.generate([{ role: 'user', content: 'plain text no markers' }]);
    expect(r.text).toBe('ANSWER: ');
  });

  it('stub_returns_LlmResponse_shape_with_zero_usage', async () => {
    const p = createStubLlmProvider();
    const r = await p.generate([{ role: 'user', content: 'x' }]);
    expect(r.usage).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  });
});
