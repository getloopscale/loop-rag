import type { LoadOptions, LoadedChunk, Loader } from './types.js';

/**
 * Plain-text loader — UTF-8 decode the entire buffer into a single chunk.
 *
 * Per plan r1-1-loaders v1.1 ADR D3: stdlib decode only, no auto-encoding
 * detection (YAGNI). UTF-8 invalid bytes are substituted with U+FFFD by
 * Node's `Buffer.toString('utf-8')` — documented edge case.
 */
export function createTxtLoader(): Loader<Buffer> {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- the Loader contract requires AsyncIterable; TXT has no I/O to await.
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const text = input.toString('utf-8');
      if (text.length === 0) {
        return;
      }
      yield {
        text,
        meta: {
          sourceUri: opts?.sourceUri ?? 'memory://buffer',
          chunkIndex: 0,
        },
      };
    },
  };
}
