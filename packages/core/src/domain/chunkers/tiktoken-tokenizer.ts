/**
 * Default `Tokenizer` implementation wrapping `tiktoken@^1.0.22` (WASM).
 *
 * Per plan r1-2-chunkers v1.1 ADR D3 + D6.
 *
 * **Terminology note (Q8 / CLAUDE.md fix surface):** the `tiktoken` npm
 * package is a **WASM** binding, NOT a native (N-API) binding. CLAUDE.md
 * § Componentes do pipeline currently describes the tokenizer as
 * "native binding"; the functional intent (fast, official-style, 1:1 with
 * Python `tiktoken`) is preserved here but the terminology in CLAUDE.md
 * needs a future honest update.
 *
 * **Consumer bundler hazard (EC-9 / DOCUMENT):** downstream consumers
 * bundling `looprag-core/chunkers` for Vite need `vite-plugin-wasm` +
 * `vite-plugin-top-level-await`; Next.js needs `experiments.asyncWebAssembly`
 * in `next.config.js`. See https://github.com/dqbd/tiktoken#bundler-setup.
 * Node 20+ server consumers work out-of-the-box.
 *
 * **Lifecycle (EC-7):** after `dispose()`, `encode` and `decode` throw
 * `ChunkerError`. `dispose()` itself is idempotent. It does not free the table of
 * the encoding, which every tokenizer of the process shares.
 */

import { get_encoding, encoding_for_model } from 'tiktoken';
import type { Tiktoken, TiktokenEncoding } from 'tiktoken';

import { ChunkerError, type Tokenizer } from './types.js';

export interface TiktokenTokenizerOptions {
  /** Named tiktoken encoding. Default: `cl100k_base` (GPT-4, text-embedding-3-*). */
  encoding?: TiktokenEncoding;
  /** Model name override (resolves to its native encoding). When supplied,
   * takes precedence over `encoding`. Example: `gpt-4o` → `o200k_base`. */
  model?: string;
}

/**
 * The table of each encoding, built once. Building one takes tens of milliseconds, and the worker
 * makes two tokenizers for each document: that was most of the time it spent on a document.
 */
const tables = new Map<string, Tiktoken>();

function tableOf(name: string, build: () => Tiktoken): Tiktoken {
  const built = tables.get(name) ?? build();
  tables.set(name, built);
  return built;
}

export function createTiktokenTokenizer(
  opts: TiktokenTokenizerOptions = {},
): Tokenizer {
  const { model, encoding = 'cl100k_base' } = opts;
  const enc = model
    ? tableOf(`model ${model}`, () => encoding_for_model(model as Parameters<typeof encoding_for_model>[0]))
    : tableOf(encoding, () => get_encoding(encoding));
  let disposed = false;

  const ensureLive = (method: 'encode' | 'decode'): void => {
    if (disposed) {
      throw new ChunkerError('tokenizer disposed', null, { method });
    }
  };

  return {
    encode(text: string): number[] {
      ensureLive('encode');
      // `encode` refuses the name of a special token, and prepares the rules for them in each call: 30 times slower on words.
      return Array.from(enc.encode_ordinary(text));
    },
    decode(tokens: number[]): string {
      ensureLive('decode');
      const bytes = enc.decode(new Uint32Array(tokens));
      return new TextDecoder().decode(bytes);
    },
    dispose(): void {
      disposed = true;
    },
  };
}
