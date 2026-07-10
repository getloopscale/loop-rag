import { describe, expect, it } from 'vitest';

import { createOfficeLoader } from './office-loader.js';
import type { OfficeNodeLike } from './office-table.js';
import { LoaderError } from './types.js';
import type { LoadedChunk } from './types.js';

async function collect(loader: { load: (b: Buffer) => AsyncIterable<LoadedChunk> }, buf: Buffer) {
  const out: LoadedChunk[] = [];
  for await (const c of loader.load(buf)) out.push(c);
  return out;
}

// Minimal officeparser-AST fixtures (structurally compatible with OfficeParserAST).
interface AttachmentFixture { type: string; mimeType: string; data: string; name: string }
interface AstFixture { content: OfficeNodeLike[]; attachments: AttachmentFixture[] }

const para = (text: string): OfficeNodeLike => ({ type: 'paragraph', text });
const cell = (text: string): OfficeNodeLike => ({ type: 'cell', text });
const row = (cells: string[]): OfficeNodeLike => ({ type: 'row', children: cells.map(cell) });
const table = (rows: string[][]): OfficeNodeLike => ({ type: 'table', children: rows.map(row) });
const sheet = (rows: string[][]): OfficeNodeLike => ({ type: 'sheet', children: rows.map(row) });
const imageAttachment = (b64: string, name = 'image1.png'): AttachmentFixture => ({
  type: 'image',
  mimeType: 'image/png',
  data: b64,
  name,
});
const ast = (content: OfficeNodeLike[], attachments: AttachmentFixture[] = []): AstFixture => ({
  content,
  attachments,
});

describe('createOfficeLoader (M3 T2.1 — hi-res tables + embedded images)', () => {
  it('yields text chunks for a text-only AST (regression — no contentType)', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve(ast([para('LOOPKNOWLEDGE_FIXTURE_OK body')])) });
    const chunks = await collect(loader, Buffer.from('fake-docx'));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]!.text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
    expect(chunks[0]!.meta.contentType).toBeUndefined();
  });

  it('yields no chunk when the AST is empty', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve(ast([])) });
    expect(await collect(loader, Buffer.from('x'))).toHaveLength(0);
  });

  it('sets sourceUri from opts', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve(ast([para('hello')])) });
    const out: LoadedChunk[] = [];
    for await (const c of loader.load(Buffer.from('x'), { sourceUri: 'file:///d.docx' })) out.push(c);
    expect(out[0]!.meta.sourceUri).toBe('file:///d.docx');
  });

  it('wraps a parse error in LoaderError with cause + context preserved', async () => {
    const cause = new Error('corrupt zip');
    const loader = createOfficeLoader({ parse: () => Promise.reject(cause) });
    const promise = (async () => {
      const out: LoadedChunk[] = [];
      for await (const c of loader.load(Buffer.from('x'), { sourceUri: 'file:///d.docx' })) out.push(c);
      return out;
    })();
    await expect(promise).rejects.toBeInstanceOf(LoaderError);
    await expect(promise).rejects.toMatchObject({ cause, context: { sourceUri: 'file:///d.docx' } });
  });

  it('emits a table chunk (markdown + meta.table) for a 2×2 table', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([para('intro'), table([['a', 'b'], ['1', '2']])])),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    const tableChunks = chunks.filter((c) => c.meta.contentType === 'table');
    expect(tableChunks).toHaveLength(1);
    expect(tableChunks[0]!.text).toContain('|');
    expect(tableChunks[0]!.text).toContain('a');
    expect(tableChunks[0]!.meta.table?.rows).toEqual([['a', 'b'], ['1', '2']]);
    // the intro text is still emitted as a (non-table) chunk
    expect(chunks.some((c) => c.meta.contentType === undefined && c.text.includes('intro'))).toBe(true);
  });

  it('filters a single-column table → emitted as text, not content_type=table (D3)', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([table([['only'], ['one']])])),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks.every((c) => c.meta.contentType !== 'table')).toBe(true);
  });

  it('emits an image chunk from an attachment via OCR', async () => {
    const b64 = Buffer.from('fake-png-bytes').toString('base64');
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([para('body')], [imageAttachment(b64)])),
      recognize: () => Promise.resolve('logo text'),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    const img = chunks.filter((c) => c.meta.contentType === 'image');
    expect(img).toHaveLength(1);
    expect(img[0]!.text).toBe('logo text');
  });

  it('drops a blank-OCR image (best-effort)', async () => {
    const b64 = Buffer.from('png').toString('base64');
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([para('body')], [imageAttachment(b64)])),
      recognize: () => Promise.resolve('   '),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks.every((c) => c.meta.contentType !== 'image')).toBe(true);
  });

  it('escapes a pipe inside a cell (EC-2) but keeps the raw cell in meta.table', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([table([['a|b', 'c'], ['1', '2']])])),
    });
    const [t] = (await collect(loader, Buffer.from('x'))).filter((c) => c.meta.contentType === 'table');
    expect(t!.text).toContain('a\\|b'); // escaped in markdown
    expect(t!.meta.table?.rows[0]).toEqual(['a|b', 'c']); // raw in meta
  });

  it('drops a bad-base64 / failing-OCR attachment without throwing (EC-3)', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([para('body')], [imageAttachment('not@@valid')])),
      recognize: () => Promise.reject(new Error('tesseract failed')),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks.some((c) => c.text.includes('body'))).toBe(true); // rest intact
    expect(chunks.every((c) => c.meta.contentType !== 'image')).toBe(true);
  });

  it('bounds emitted images and tables at maxImages / maxTables (EC-1)', async () => {
    const b64 = Buffer.from('png').toString('base64');
    const manyTables = Array.from({ length: 5 }, () => table([['a', 'b'], ['1', '2']]));
    const manyImages = Array.from({ length: 5 }, (_v, i) => imageAttachment(b64, `img${i}.png`));
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast(manyTables, manyImages)),
      recognize: () => Promise.resolve('img text'),
      maxTables: 2,
      maxImages: 3,
    });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks.filter((c) => c.meta.contentType === 'table')).toHaveLength(2);
    expect(chunks.filter((c) => c.meta.contentType === 'image')).toHaveLength(3);
  });

  it('emits one table chunk per XLSX sheet (EC-4)', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([sheet([['a', 'b'], ['1', '2']]), sheet([['c', 'd'], ['3', '4']])])),
    });
    const tables = (await collect(loader, Buffer.from('x'))).filter((c) => c.meta.contentType === 'table');
    expect(tables).toHaveLength(2);
    expect(tables[0]!.meta.table?.rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(tables[1]!.meta.table?.rows).toEqual([['c', 'd'], ['3', '4']]);
  });

  it('M4 textOnly — skips image OCR and folds tables into text (fast tier)', async () => {
    let recognizeCalls = 0;
    const b64 = Buffer.from('png').toString('base64');
    const loader = createOfficeLoader({
      textOnly: true,
      parse: () => Promise.resolve(ast([para('intro'), table([['a', 'b'], ['1', '2']])], [imageAttachment(b64)])),
      recognize: () => {
        recognizeCalls++;
        return Promise.resolve('logo');
      },
    });
    const chunks = await collect(loader, Buffer.from('x'));
    // no structured table/image chunks
    expect(chunks.every((c) => c.meta.contentType === undefined)).toBe(true);
    // the OCR path is never invoked (the expensive work is skipped)
    expect(recognizeCalls).toBe(0);
    // the table's cell text is preserved as plain text
    const allText = chunks.map((c) => c.text).join('\n');
    expect(allText).toContain('intro');
    expect(allText).toContain('a b');
    expect(allText).toContain('1 2');
  });

  it('M4 hi_res default unchanged — tables + images still emit without textOnly', async () => {
    const b64 = Buffer.from('png').toString('base64');
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([table([['a', 'b'], ['1', '2']])], [imageAttachment(b64)])),
      recognize: () => Promise.resolve('logo text'),
    });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks.some((c) => c.meta.contentType === 'table')).toBe(true);
    expect(chunks.some((c) => c.meta.contentType === 'image')).toBe(true);
  });

  it('pads a ragged table to a rectangular grid (EC-5)', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([table([['a', 'b', 'c'], ['1']])])),
    });
    const [t] = (await collect(loader, Buffer.from('x'))).filter((c) => c.meta.contentType === 'table');
    expect(t!.meta.table?.rows).toEqual([['a', 'b', 'c'], ['1', '', '']]);
  });
});
