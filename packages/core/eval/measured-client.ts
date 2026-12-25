import type { OpenAIChatClient } from '../src/domain/llm-providers/index.js';

/** What one call to the model took. */
export interface ModelCall {
  readonly ms: number;
  readonly input: number;
  readonly cached: number;
  /** Every token paid as output. */
  readonly output: number;
  /** The part of `output` spent on reasoning, which the reader never sees. */
  readonly reasoning: number;
}

interface Usage {
  readonly prompt_tokens?: number | null;
  readonly completion_tokens?: number | null;
  readonly prompt_tokens_details?: { readonly cached_tokens?: number | null } | null;
  readonly completion_tokens_details?: { readonly reasoning_tokens?: number | null } | null;
}

/** A client that writes down the time and the tokens of each call, and can set the reasoning effort. */
export function measuredClient(
  inner: OpenAIChatClient,
  calls: ModelCall[],
  reasoningEffort?: string,
): OpenAIChatClient {
  return {
    chat: {
      completions: {
        create: async (params, options) => {
          const started = performance.now();
          const reply = await inner.chat.completions.create(
            reasoningEffort ? { ...params, reasoning_effort: reasoningEffort } : params,
            options,
          );
          const usage = (reply as { usage?: Usage | null }).usage;
          calls.push({
            ms: Math.round(performance.now() - started),
            input: usage?.prompt_tokens ?? 0,
            cached: usage?.prompt_tokens_details?.cached_tokens ?? 0,
            output: usage?.completion_tokens ?? 0,
            reasoning: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
          });
          return reply;
        },
      },
    },
  };
}

/** One line per kind of call, in Markdown. */
export function renderCalls(kinds: Readonly<Record<string, readonly ModelCall[]>>): string {
  const lines = ['### Model calls', '', '| For | Calls | Median ms | p95 ms | Input tokens | From cache | Output tokens | Of them reasoning |', '| --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const [kind, calls] of Object.entries(kinds)) {
    if (calls.length === 0) continue;
    const ms = calls.map((c) => c.ms).sort((a, b) => a - b);
    const at = (p: number): number => ms[Math.max(0, Math.ceil(p * ms.length) - 1)]!;
    const average = (key: 'input' | 'cached' | 'output' | 'reasoning'): number =>
      Math.round(calls.reduce((sum, c) => sum + c[key], 0) / calls.length);
    lines.push(`| ${kind} | ${calls.length} | ${at(0.5)} | ${at(0.95)} | ${average('input')} | ${average('cached')} | ${average('output')} | ${average('reasoning')} |`);
  }
  return `${lines.join('\n')}\n`;
}
