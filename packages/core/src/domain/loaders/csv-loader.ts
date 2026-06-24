/**
 * CSV loader — parses csv via `papaparse` and renders rows as readable text
 * (M8 blueprint ADR / Q3). Robust quoting/escaping (Rule 9) beats dumping raw
 * csv; readable rows retrieve better than a comma blob.
 */

import type { ParseResult } from 'papaparse';

import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

/** Render one parsed row as `cell | cell | cell` (readable, quoting already resolved). */
function renderRow(row: readonly string[]): string {
  return row.map((c) => String(c ?? '').trim()).join(' | ');
}

export function createCsvLoader(): Loader<Buffer> {
  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      // Lazy-import papaparse (optionalDependency — install only what you use),
      // consistent with the office/ocr loaders + the M7 provider seams.
      const Papa = (await import('papaparse')).default;
      const csv = input.toString('utf-8');
      const parsed: ParseResult<string[]> = Papa.parse<string[]>(csv, { skipEmptyLines: true });
      if (parsed.errors.length > 0 && parsed.data.length === 0) {
        throw new LoaderError(`Failed to parse CSV: ${parsed.errors[0]?.message ?? 'unknown'}`, parsed.errors, {
          sourceUri: loadOpts?.sourceUri,
        });
      }
      const text = parsed.data
        .filter((row) => Array.isArray(row) && row.some((c) => String(c ?? '').trim().length > 0))
        .map(renderRow)
        .join('\n');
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
