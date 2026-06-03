import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createTxtLoader } from '../../../src/loaders/txt-loader.js';
import type { LoadedChunk } from '../../../src/loaders/types.js';
import { fixturePath } from '../_helpers/fixtures.js';

async function collect(iter: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('TxtLoader (T1.1)', () => {
  it('loads txt fixture into >= 1 chunks', async () => {
    const buf = await readFile(fixturePath('txt/hello.txt'));
    const chunks = await collect(createTxtLoader().load(buf));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('emitted chunk.text equals the UTF-8 decoding of the buffer', async () => {
    const buf = await readFile(fixturePath('txt/hello.txt'));
    const expected = buf.toString('utf-8');
    const chunks = await collect(createTxtLoader().load(buf));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(expected);
  });

  it('empty Buffer yields 0 chunks (documented behaviour)', async () => {
    const chunks = await collect(createTxtLoader().load(Buffer.alloc(0)));
    expect(chunks).toHaveLength(0);
  });

  it('opts.sourceUri overrides the default memory:// URI', async () => {
    const buf = Buffer.from('content', 'utf-8');
    const chunks = await collect(
      createTxtLoader().load(buf, { sourceUri: 'file:///tmp/a.txt' }),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('file:///tmp/a.txt');
  });

  it('default chunkIndex is 0 for the single chunk', async () => {
    const buf = Buffer.from('text', 'utf-8');
    const chunks = await collect(createTxtLoader().load(buf));
    expect(chunks[0]?.meta.chunkIndex).toBe(0);
    expect(chunks[0]?.meta.sourceUri).toBe('memory://buffer');
  });

  it('preserves BOM and CRLF when loading utf8-bom.txt (EC-2 byte preservation)', async () => {
    const buf = await readFile(fixturePath('txt/utf8-bom.txt'));
    const chunks = await collect(createTxtLoader().load(buf));
    expect(chunks).toHaveLength(1);
    // BOM is U+FEFF (encoded as 0xEF 0xBB 0xBF in UTF-8); after decode it appears as the BOM code point at index 0
    expect(chunks[0]?.text.charCodeAt(0)).toBe(0xfeff);
    expect(chunks[0]?.text).toContain('\r\n');
  });
});
