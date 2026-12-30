import { describe, expect, it } from 'vitest';

import { createRecursiveCharacterChunker } from './recursive-character-chunker.js';

/** One token for each word, so that the sizes below are plain to see. */
const tokenizer = { encode: (text: string) => (text.match(/\S+/gu) ?? []).map((_, index) => index) };
const words = (word: string, count: number): string => Array.from({ length: count }, (_, i) => `${word}${i}`).join(' ');

async function passagesOf(text: string): Promise<string[]> {
  const chunker = createRecursiveCharacterChunker({ tokenizer: tokenizer as never, chunkSize: 20, chunkOverlap: 4 });
  const loaded = (async function* () {
    yield { text, meta: { sourceUri: 's', chunkIndex: 0 } };
  })();
  const passages: string[] = [];
  for await (const fragment of chunker.chunk(loaded as never)) passages.push(fragment.text);
  return passages;
}

const onlyHeadings = (passages: string[]): string[] =>
  passages.filter((passage) => passage.split('\n').every((line) => line === '' || line.startsWith('#')));

describe('a heading (#360)', () => {
  it.each([
    ['before a section that is cut in parts', 50],
    ['before a section that fills a passage', 19],
  ])('goes with the text under it, %s', async (_case, count) => {
    const passages = await passagesOf(
      `# Handbook\n\n## Refunds\n\n${words('refund', count)}\n\n## Delivery\n\n${words('delivery', count)}`,
    );
    expect(onlyHeadings(passages)).toEqual([]);
    expect(passages[0]).toContain('# Handbook\n\n## Refunds\n\nrefund0 ');
    expect(passages.some((passage) => passage.includes('## Delivery\n\ndelivery0 '))).toBe(true);
  });

  it('goes with the text before it at the end of a document', async () => {
    const passages = await passagesOf(`${words('refund', 50)}\n\n## Notes`);
    expect(onlyHeadings(passages)).toEqual([]);
    expect(passages.at(-1)).toMatch(/refund49\n\n## Notes$/);
  });

  it('does not make a passage grow without end in a document of headings', async () => {
    const passages = await passagesOf(Array.from({ length: 200 }, (_, i) => `## Part ${i}`).join('\n\n') + `\n\n${words('x', 50)}`);
    expect(Math.max(...passages.map((passage) => tokenizer.encode(passage).length))).toBeLessThanOrEqual(40);
  });
});
