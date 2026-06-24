/**
 * Office loader — extracts text from docx / pptx / xlsx via `officeparser` v7
 * (M8 blueprint ADR D1: one MIT lib for all three OOXML formats).
 *
 * officeparser v7 `parseOffice(buffer)` returns an AST (accepts Buffer/
 * ArrayBuffer directly — no temp file, EC-1/D3); `generate(ast, 'text')`
 * yields plain text via `ConversionResult.value`. The `parse` seam is
 * injectable so unit tests stay deterministic without real binary parsing
 * (mirrors the M7 adapter client seam).
 */

import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

export interface OfficeLoaderOptions {
  /** Buffer → plain text. Default lazy-imports officeparser
   * (`parseOffice` → `generate(ast,'text')`). Injected in tests. */
  parse?: (input: Buffer) => Promise<string>;
}

/** Default officeparser-backed text extraction (lazy import — optionalDependency). */
async function defaultParse(input: Buffer): Promise<string> {
  const op = await import('officeparser');
  const ast = await op.parseOffice(input);
  // generate(ast, 'text') → ConversionResult whose `value` is the plain text.
  const result = (await op.generate(ast, 'text')) as { value: unknown };
  return typeof result.value === 'string' ? result.value : '';
}

export function createOfficeLoader(opts: OfficeLoaderOptions = {}): Loader<Buffer> {
  const parse = opts.parse ?? defaultParse;
  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      let text: string;
      try {
        text = await parse(input);
      } catch (err) {
        throw new LoaderError(
          `Failed to extract text from office document: ${err instanceof Error ? err.message : String(err)}`,
          err,
          { sourceUri: loadOpts?.sourceUri },
        );
      }
      if (text.trim().length === 0) return;
      yield {
        text,
        meta: {
          sourceUri: loadOpts?.sourceUri ?? 'memory://buffer',
          chunkIndex: 0,
        },
      };
    },
  };
}
