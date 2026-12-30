import { describe, expect, it } from 'vitest';

import { createRecursiveCharacterChunker } from '../../chunkers/recursive-character-chunker.js';
import type { ChunkedFragment } from '../../chunkers/types.js';
import type { LoadedChunk } from '../../loaders/types.js';

import { placePassages } from './passage-places.js';

/** One token for each word, which is enough to cut a text. */
const words: string[] = [];
const tokenizer = {
  encode: (text: string) => (text.match(/\S+|\s+/g) ?? []).map((word) => words.push(word) - 1),
  decode: (tokens: number[]) => tokens.map((token) => words[token]).join(''),
};

async function cut(parts: readonly string[], chunkSize = 40, chunkOverlap = 8): Promise<ChunkedFragment[]> {
  async function* load(): AsyncIterable<LoadedChunk> {
    for (const [chunkIndex, text] of parts.entries()) yield { text, meta: { sourceUri: 'memory://a', chunkIndex } };
  }
  const found: ChunkedFragment[] = [];
  for await (const fragment of createRecursiveCharacterChunker({ tokenizer, chunkSize, chunkOverlap }).chunk(load())) found.push(fragment);
  return found;
}
const paragraph = (about: string, n: number): string => `${about} ${String(n)}: férias de 30 dias.  Peça antes (2 semanas), "sempre".\nDepois, avise.`;

describe('placePassages', () => {
  it('gives the place that has exactly the passage', async () => {
    const text = ['# Férias', '', '## Regras', ...Array.from({ length: 30 }, (_, n) => `${paragraph('Regra', n % 4)}\n`), '## Fim'].join('\n');
    const placed = placePassages(await cut([text]), { text, version: 3 });
    expect(placed.length).toBeGreaterThan(8);
    let before = -1;
    for (const { text: passage, meta } of placed) {
      expect(text.slice(meta.spanStart, meta.spanEnd)).toBe(passage);
      expect(meta.spanStart).toBeGreaterThan(before);
      expect(meta.documentVersion).toBe(3);
      expect(meta).not.toHaveProperty('pageNumber');
      before = meta.spanStart!;
    }
    expect(placed.at(-1)!.meta.spanEnd).toBe(text.length);
  });

  it.each([40, 300])('gives the pages of a passage of up to %i tokens, also when it goes over to the next one', async (size) => {
    const pages = [1, 2, 3, 4].map((page) => Array.from({ length: 5 }, (_, n) => paragraph(`Página ${String(page)}`, n)).join('\n'));
    const text = pages.join('\n');
    const starts = pages.map((_, n) => [pages.slice(0, n).join('\n').length + (n === 0 ? 0 : 1), n + 1] as const);
    // The loaded parts are joined with an empty line, and the stored text with a line break.
    const placed = placePassages(await cut(pages, size), { text, version: 1, pages: starts });
    for (const { text: passage, meta } of placed) {
      expect(text.slice(meta.spanStart, meta.spanEnd)).toBe(passage);
      const named = [...passage.matchAll(/Página (\d)/g)].map((match) => Number(match[1]));
      expect(named[0]).toBeGreaterThanOrEqual(meta.pageNumber!);
      expect(named.at(-1)).toBeLessThanOrEqual(meta.lastPage ?? meta.pageNumber!);
    }
    expect(placed[0]!.meta.pageNumber).toBe(1);
    expect(placed.at(-1)!.meta.lastPage ?? placed.at(-1)!.meta.pageNumber).toBe(4);
    expect(placed.some(({ meta }) => meta.lastPage !== undefined)).toBe(size === 300);
  });

  it('gives no place to a passage that is not in the text, and goes on', () => {
    const fragment = (text: string): ChunkedFragment => ({ text, tokenCount: 1, meta: { sourceUri: 'memory://a', chunkIndex: 0 } });
    const placed = placePassages(['one', 'not here', 'two'].map(fragment), { text: 'one two', version: 1 });
    expect(placed.map(({ meta }) => meta.spanStart)).toEqual([0, undefined, 4]);
  });
});
