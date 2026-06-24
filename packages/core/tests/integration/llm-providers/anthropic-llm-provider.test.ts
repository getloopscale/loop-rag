/**
 * M7 — LIVE integration test for the Anthropic LlmProvider.
 * Env-gated by ANTHROPIC_API_KEY (EC-2 — parity/live verification is gated,
 * never a deterministic CI gate). Skips when the key is absent.
 */
import { describe, expect, it } from 'vitest';

import { createAnthropicLlmProvider } from '../../../src/domain/llm-providers/anthropic-llm-provider.js';

describe('Anthropic LlmProvider (live)', () => {
  it.skipIf(!process.env['ANTHROPIC_API_KEY'])(
    'generate() returns text + usage from the real Messages API',
    async () => {
      const provider = createAnthropicLlmProvider({ apiKey: process.env['ANTHROPIC_API_KEY']! });
      const res = await provider.generate(
        [
          { role: 'system', content: 'Answer in one word.' },
          { role: 'user', content: 'What is the capital of France?' },
        ],
        { maxTokens: 16 },
      );
      expect(res.text.toLowerCase()).toContain('paris');
      expect(['stop', 'length']).toContain(res.finishReason);
      expect(res.usage?.promptTokens).toBeGreaterThan(0);
      expect(res.usage?.completionTokens).toBeGreaterThan(0);
    },
    30_000,
  );

  it.skipIf(!process.env['ANTHROPIC_API_KEY'])(
    'generateStream() yields text deltas then a final delta',
    async () => {
      const provider = createAnthropicLlmProvider({ apiKey: process.env['ANTHROPIC_API_KEY']! });
      let text = '';
      let finished = false;
      for await (const d of provider.generateStream!(
        [{ role: 'user', content: 'Say "hello".' }],
        { maxTokens: 16 },
      )) {
        text += d.text;
        if (d.finishReason !== undefined) finished = true;
      }
      expect(finished).toBe(true);
      expect(text.length).toBeGreaterThan(0);
    },
    30_000,
  );
});
