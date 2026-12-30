/**
 * CSV loader — parses csv via `papaparse` and renders rows as readable text
 * (M8 blueprint ADR / Q3). Robust quoting/escaping (Rule 9) beats dumping raw
 * csv; readable rows retrieve better than a comma blob. The first row names the columns, and
 * every other row carries those names, so a passage cut from a long file still says what each
 * value is.
 */

import type { ParseResult } from 'papaparse';

import { createRowWriter, type PlacedCell } from './named-rows.js';
import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

/** The cells of a row that hold a value. */
const placed = (row: readonly string[]): PlacedCell[] =>
  row.map((value, column): PlacedCell => [column, value.trim()]).filter(([, value]) => value !== '');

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
      const [columns = [], ...rows] = parsed.data.filter((row) => placed(row).length > 0);
      const names = new Map(placed(columns));
      const write = createRowWriter();
      const text = [columns.map((name) => name.trim()).join(' | '), ...rows.map((row) => write(placed(row), names))].join('\n');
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
