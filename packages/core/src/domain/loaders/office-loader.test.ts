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
/** A row as the parser gives it: an empty cell is left out, and the others say their column. */
const placedRow = (cells: Record<number, string>): OfficeNodeLike => ({
  type: 'row',
  children: Object.entries(cells).map(([col, text]) => ({ type: 'cell', text, metadata: { row: 0, col: Number(col) } })),
});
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
    const loader = createOfficeLoader({ parse: () => Promise.resolve(ast([para('LOOPRAG_FIXTURE_OK body')])) });
    const chunks = await collect(loader, Buffer.from('fake-docx'));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]!.text).toContain('LOOPRAG_FIXTURE_OK');
    expect(chunks[0]!.meta.contentType).toBeUndefined();
  });

  it('keeps the notes of a slide that has nothing else', async () => {
    const slide = { type: 'slide', children: [], notes: [{ type: 'note', children: [para('Say thank you')] }] };
    const chunks = await collect(createOfficeLoader({ parse: () => Promise.resolve(ast([slide])) }), Buffer.from('x'));
    expect(chunks.map((c) => c.text)).toEqual(['Speaker notes: Say thank you']);
  });

  it.each([
    ['0.07', '0%', '7%'],
    ['0.1234', '0%', '12.34%'],
    ['-0.5', '0%;[Red]-0%', '-50%'],
    ['0.5', '0.0" % of the total"', '0.5 % of the total'],
    ['0.5', '0.0\\%', '0.5 %'],
    ['1234.5', '#,##0.00', '1234.5'],
    ['1234.5', '"R$" #,##0.00', 'R$ 1234.5'],
    ['1234.5', '[$R$-416] #,##0.00;[Red]-[$R$-416] #,##0.00', 'R$ 1234.5'],
    ['10', '#,##0.00\\ [$€-407]', '10 €'],
    ['-7', '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', '$ -7'],
    ['2.5', 'General" kg"', '2.5 kg'],
    ['1000', '#,##0', '1000'],
    ['5', '[$-409]0.00', '5'],
    ['5551234', '000\\-0000', '5551234'],
    // The format shows `1,235K`. The unit next to the whole number would multiply it by a thousand.
    ['1234500', '#,##0,"K"', '1234500'],
  ])('reads the number %s with the format %s as %s', async (text, numberFormat, expected) => {
    const cells = [{ type: 'cell', text, metadata: { row: 0, col: 0, valueType: 'number', numberFormat } }];
    const parsed = ast([{ type: 'sheet', children: [{ type: 'row', children: cells }] }]);
    const chunks = await collect(createOfficeLoader({ parse: () => Promise.resolve(parsed) }), Buffer.from('x'));
    expect(chunks.map((c) => c.text)).toEqual([expected]);
  });

  it('does not take a row of amounts for the names of the columns', async () => {
    const row = (...values: string[]) => ({
      type: 'row',
      children: values.map((text, col) => ({ type: 'cell', text, metadata: { col, valueType: 'number', numberFormat: '"R$" 0' } })),
    });
    const parsed = ast([{ type: 'sheet', children: [row('1', '2', '3'), row('4', '5', '6')] }]);
    const chunks = await collect(createOfficeLoader({ parse: () => Promise.resolve(parsed), textOnly: true }), Buffer.from('x'));
    expect(chunks.map((c) => c.text)).toEqual(['R$ 1 | R$ 2 | R$ 3\nR$ 4 | R$ 5 | R$ 6']);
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

  it('reads each picture once, where it is in the document', async () => {
    const picture = (name: string): OfficeNodeLike => ({
      type: 'paragraph', text: '', children: [{ type: 'image', text: '', metadata: { attachmentName: name } }],
    });
    const read: string[] = [];
    const loader = createOfficeLoader({
      parse: () =>
        Promise.resolve(
          ast(
            [para('before'), picture('plan.png'), para('after'), picture('plan.png')],
            [imageAttachment(Buffer.from('logo').toString('base64'), 'logo.png'), imageAttachment(Buffer.from('plan').toString('base64'), 'plan.png')],
          ),
        ),
      recognize: (image) => {
        read.push(image.toString());
        return Promise.resolve(`text of the ${image.toString()}`);
      },
    });
    expect((await collect(loader, Buffer.from('x'))).map((c) => c.text)).toEqual(['before', 'text of the plan', 'after', 'text of the logo']);
    expect(read).toEqual(['plan', 'logo']);
  });

  it('stops at the limit of pictures when none of them has text', async () => {
    let reads = 0;
    const icons = Array.from({ length: 9 }, (_v, i) => imageAttachment(Buffer.from('icon').toString('base64'), `icon${i}.png`));
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([para('body')], icons)),
      recognize: () => {
        reads++;
        return Promise.resolve('');
      },
      maxImages: 3,
    });
    await collect(loader, Buffer.from('x'));
    expect(reads).toBe(3);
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
    expect(allText).toContain('a | b');
    expect(allText).toContain('1 | 2');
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

  it('keeps each value of a sheet under its column when a cell is empty', async () => {
    const stock: OfficeNodeLike = {
      type: 'sheet',
      children: [placedRow({ 0: 'Product', 1: 'City', 2: 'Price' }), placedRow({ 0: 'Pen', 2: '1.5' })],
    };
    const load = (textOnly: boolean) =>
      collect(createOfficeLoader({ textOnly, parse: () => Promise.resolve(ast([stock])) }), Buffer.from('x'));

    expect((await load(true))[0]!.text).toBe('Product | City | Price\nProduct: Pen | Price: 1.5');
    const [chunk] = await load(false);
    expect(chunk!.text).toBe('Product | City | Price\nProduct: Pen | Price: 1.5');
    expect(chunk!.meta.table?.rows).toEqual([['Product', 'City', 'Price'], ['Pen', '', '1.5']]);
  });

  it('keeps a row that starts after an empty column', async () => {
    const parse = () => Promise.resolve(ast([{ type: 'table', children: [placedRow({ 0: 'a', 1: 'b' }), placedRow({ 1: '2' })] }]));
    const [chunk] = await collect(createOfficeLoader({ parse }), Buffer.from('x'));
    expect(chunk!.meta.table?.rows).toEqual([['a', 'b'], ['', '2']]);
  });

  it('marks an empty cell of a table that has no names, in the fast tier', async () => {
    const node: OfficeNodeLike = { type: 'table', children: [placedRow({ 0: 'Plan', 1: '2024', 2: '2025' }), placedRow({ 0: 'Basic', 2: '120' })] };
    const parse = () => Promise.resolve(ast([node]));
    const [chunk] = await collect(createOfficeLoader({ parse, textOnly: true }), Buffer.from('x'));
    expect(chunk!.text).toBe('Plan | 2024 | 2025\nBasic |  | 120');
  });

  it('names the columns of a sheet that starts with a title', async () => {
    const parse = () =>
      Promise.resolve(ast([sheet([['Price list'], ['Product', 'City', 'Price'], ['Pen', 'Recife', '1.5']])]));
    const [chunk] = await collect(createOfficeLoader({ parse, textOnly: true }), Buffer.from('x'));
    expect(chunk!.text).toBe('Price list\nProduct | City | Price\nProduct: Pen | City: Recife | Price: 1.5');
  });

  it('does not take the first line of a form for the names of columns', async () => {
    const parse = () => Promise.resolve(ast([sheet([['Name', 'Ana'], ['City', 'Recife']])]));
    const [chunk] = await collect(createOfficeLoader({ parse, textOnly: true }), Buffer.from('x'));
    expect(chunk!.text).toBe('Name | Ana\nCity | Recife');
  });

  it('keeps every row and every column of a large sheet in the text', async () => {
    const wide = Array.from({ length: 150 }, (_v, i) => `c${i}`);
    const rows = [wide, ...Array.from({ length: 3000 }, (_v, i) => [`item ${i}`, 'x', 'y'])];
    for (const textOnly of [true, false]) {
      const parse = () => Promise.resolve(ast([sheet(rows)]));
      const [chunk] = await collect(createOfficeLoader({ parse, textOnly }), Buffer.from('x'));
      expect(chunk!.text).toContain('c0: item 2999 | c1: x');
      expect(chunk!.text).toContain('c149');
      expect(chunk!.meta.table?.rows.length ?? 0).toBeLessThanOrEqual(2000);
    }
  });

  it('keeps the text of the tables above maxTables', async () => {
    const parse = () => Promise.resolve(ast([table([['a', 'b'], ['1', '2']]), table([['c', 'd'], ['3', '4']])]));
    const chunks = await collect(createOfficeLoader({ parse, maxTables: 1 }), Buffer.from('x'));
    expect(chunks.map((c) => [c.meta.contentType, c.text.includes('3')])).toEqual([['table', false], [undefined, true]]);
  });

  it('pads a ragged table to a rectangular grid (EC-5)', async () => {
    const loader = createOfficeLoader({
      parse: () => Promise.resolve(ast([table([['a', 'b', 'c'], ['1']])])),
    });
    const [t] = (await collect(loader, Buffer.from('x'))).filter((c) => c.meta.contentType === 'table');
    expect(t!.meta.table?.rows).toEqual([['a', 'b', 'c'], ['1', '', '']]);
  });
});
