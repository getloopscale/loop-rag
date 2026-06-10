/**
 * Deterministic stub LlmProvider for CI/testing.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T1.2 + blueprint D3:
 *  - Default behavior: echoes `[shortId]` markers found in the input prompt
 *    verbatim. Enables Goal SMART gate (c) deterministic e2e — when the
 *    pipeline injects markers via `formatChunksForPrompt`, the stub echoes
 *    them back so `extractCitations` recovers exact chunk_ids.
 *  - `responseTransformer` opt enables custom test scenarios (e.g., zero
 *    markers for EC-4 compliance-failure test; LengthFinishReasonError
 *    simulation in R3.1 future).
 *  - Zero deps (only consumes `LlmProvider` types from T1.1).
 */

import type { LlmDelta, LlmProvider, LlmResponse, Message } from './types.js';

export interface StubLlmProviderOptions {
  /** Optional override — by default the stub echoes `[shortId]` markers
   * from the input prompt prefixed with "ANSWER: ". Pass a custom
   * transformer to simulate other LLM behaviors (compliance failure,
   * length cutoff, etc.). */
  responseTransformer?: (messages: Message[]) => string;
}

const MARKER_PATTERN = /\[[a-z0-9]{7,8}\]/gi;

function echoMarkers(messages: Message[]): string {
  const inputText = messages.map((m) => m.content).join('\n');
  const markers = Array.from(inputText.matchAll(MARKER_PATTERN)).map((m) => m[0]);
  return `ANSWER: ${markers.join(' ')}`;
}

export function createStubLlmProvider(
  opts: StubLlmProviderOptions = {},
): LlmProvider {
  const transformer = opts.responseTransformer ?? echoMarkers;
  return {
    generate(messages: Message[]): Promise<LlmResponse> {
      const text = transformer(messages);
      return Promise.resolve({
        text,
        finishReason: 'stop' as const,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      });
    },

    // R3.3: stub streaming — splits full text into word-level chunks
    // eslint-disable-next-line @typescript-eslint/require-await
    async *generateStream(messages: Message[]): AsyncIterable<LlmDelta> {
      const text = transformer(messages);
      const words = text.split(' ');
      for (let i = 0; i < words.length; i++) {
        const isLast = i === words.length - 1;
        yield {
          text: i === 0 ? words[i]! : ` ${words[i]!}`,
          ...(isLast ? { finishReason: 'stop' as const, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } } : {}),
        };
      }
    },
  };
}
