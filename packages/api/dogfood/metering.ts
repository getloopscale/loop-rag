/**
 * r4-api-dogfood-live-foundation T1.1 — metering decorators for the dogfood
 * metrics ledger (ADR D2). Pure DIP wrappers around the real `Embedder` /
 * `LlmProvider` that forward every call AND accumulate token usage for the run.
 *
 * - Embedder.embed/embedBatch return no usage → input tokens are counted with the
 *   same tiktoken encoder the lib chunks with (actual input-token count, not a guess).
 * - LlmProvider.generate/generateStream expose `usage` on the response/final delta
 *   (when the provider reports it) → accumulated exactly.
 *
 * Zero lib change; the decorators depend only on the ports.
 */
import type { Tokenizer } from '@usetheo/rag/chunkers';
import type { Embedder } from '@usetheo/rag/embedders';
import type { LlmDelta, LlmProvider, LlmResponse, Message } from '@usetheo/rag/llm-providers';

export interface EmbedderUsage {
  readonly tokensIn: number;
}

/** Wrap an Embedder, counting input tokens (tiktoken) per embed/embedBatch call. */
export function meteringEmbedder(
  real: Embedder,
  tokenizer: Tokenizer,
): { embedder: Embedder; usage: () => EmbedderUsage } {
  let tokensIn = 0;
  const count = (text: string): number => tokenizer.encode(text).length;
  const embedder: Embedder = {
    provider: real.provider,
    model: real.model,
    embed(text, opts) {
      tokensIn += count(text);
      return real.embed(text, opts);
    },
    embedBatch(texts, opts) {
      for (const t of texts) tokensIn += count(t);
      return real.embedBatch(texts, opts);
    },
    ...(real.dispose !== undefined ? { dispose: (): void => real.dispose!() } : {}),
  };
  return { embedder, usage: () => ({ tokensIn }) };
}

export interface LlmUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** Wrap an LlmProvider, accumulating usage from generate + generateStream. */
export function meteringLlmProvider(
  real: LlmProvider,
): { llmProvider: LlmProvider; usage: () => LlmUsage } {
  let promptTokens = 0;
  let completionTokens = 0;
  const add = (u: LlmResponse['usage']): void => {
    if (u !== undefined) {
      promptTokens += u.promptTokens;
      completionTokens += u.completionTokens;
    }
  };
  const llmProvider: LlmProvider = {
    async generate(messages: Message[], opts) {
      const r = await real.generate(messages, opts);
      add(r.usage);
      return r;
    },
  };
  if (real.generateStream !== undefined) {
    const realStream = real.generateStream.bind(real);
    llmProvider.generateStream = async function* (
      messages: Message[],
      opts,
    ): AsyncIterable<LlmDelta> {
      for await (const delta of realStream(messages, opts)) {
        add(delta.usage);
        yield delta;
      }
    };
  }
  return { llmProvider, usage: () => ({ promptTokens, completionTokens }) };
}
