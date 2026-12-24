/**
 * CSV loader — parses csv via `papaparse` and renders rows as readable text
 * (M8 blueprint ADR / Q3). Robust quoting/escaping (Rule 9) beats dumping raw
 * csv; readable rows retrieve better than a comma blob. The first row names the columns, and
 * every other row carries those names, so a passage cut from a long file still says what each
 * value is.
 */

import type { ParseResult } from 'papaparse';

import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

const cell = (value: string | undefined): string => (value ?? '').trim();

/** One row as `name: Ana | city: Recife`. An empty cell is left out, a cell with no column has no name. */
function renderRow(row: readonly string[], columns: readonly string[]): string {
  return row
    .map((value, i) => (cell(value) !== '' && cell(columns[i]) !== '' ? `${cell(columns[i])}: ${cell(value)}` : cell(value)))
    .filter((text) => text !== '')
    .join(' | ');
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
      const [columns = [], ...rows] = parsed.data.filter((row) => row.some((c) => cell(c) !== ''));
      const text = [columns.map(cell).join(' | '), ...rows.map((row) => renderRow(row, columns))].join('\n');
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
