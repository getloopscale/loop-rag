import { describe, expect, it } from 'vitest';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '../chunkers/index.js';

import { createCsvLoader } from './csv-loader.js';

async function loadText(buf: Buffer): Promise<string> {
  const loader = createCsvLoader();
  const parts: string[] = [];
  for await (const c of loader.load(buf)) parts.push(c.text);
  return parts.join('\n');
}

describe('createCsvLoader', () => {
  it('renders rows as readable text', async () => {
    const csv = 'name,city\nAlice,Paris\nBob,Berlin';
    const text = await loadText(Buffer.from(csv));
    expect(text).toContain('Alice');
    expect(text).toContain('Paris');
    expect(text).toContain('name: Bob | city: Berlin');
  });

  it('handles quoted commas and newlines intact', async () => {
    const csv = 'col\n"a, b"\n"line1\nline2"';
    const text = await loadText(Buffer.from(csv));
    expect(text).toContain('a, b'); // quoted comma preserved inside the cell
    expect(text).toContain('line1');
    expect(text).toContain('line2');
  });

  it('yields no chunk for an empty csv', async () => {
    const text = await loadText(Buffer.from('   \n  \n'));
    expect(text).toBe('');
  });

  it('tolerates ragged rows best-effort (no crash)', async () => {
    // inconsistent column counts — papaparse yields field-mismatch warnings but data;
    // the loader must render best-effort, never throw.
    const csv = 'a,b,c\n1,2\n3,4,5,6';
    const text = await loadText(Buffer.from(csv));
    expect(text).toContain('a: 1 | b: 2');
    expect(text).toContain('a: 3 | b: 4 | c: 5 | 6');
  });

  it('names the columns in every passage of a long file', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => `Cliente ${i},Recife`);
    const loader = createCsvLoader();
    const chunker = createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() });
    const texts: string[] = [];
    for await (const c of chunker.chunk(loader.load(Buffer.from(['nome,cidade', ...rows].join('\n'))))) texts.push(c.text);
    expect(texts.length).toBeGreaterThan(1);
    for (const text of texts) expect(text).toMatch(/nome: Cliente \d+ \| cidade: Recife/);
  });

  it('does not let long names make a small file huge', async () => {
    const csv = [`${'a'.repeat(5_000)},${'b'.repeat(5_000)}`, ...Array<string>(2_000).fill('x,y')].join('\n');
    const text = await loadText(Buffer.from(csv));
    expect(text.length).toBeLessThan(1_000_000);
    expect(text).toContain('a'.repeat(5_000)); // the first row keeps the whole name
  });

  it('stops repeating the names when they would outgrow the file many times', async () => {
    const names = Array.from({ length: 50 }, (_, i) => `${i}${'n'.repeat(90)}`).join(',');
    const rows = Array<string>(10_000).fill(Array<string>(50).fill('v').join(','));
    const csv = [names, ...rows].join('\n');
    const text = await loadText(Buffer.from(csv));
    expect(text.length).toBeLessThan(30_000_000);
    expect(text.split('\n')).toHaveLength(10_001);
    expect(text.endsWith('v | v')).toBe(true);
  });

  it.each([
    ['a sheet with many empty columns', 60, 2],
    ['a survey with long questions', 20, 20],
  ])('names the columns down to the last row of %s', async (_name, columns, filled) => {
    const header = Array.from({ length: columns }, (_, i) => `${i} ${'long question '.repeat(6)}`).join(',');
    const row = Array.from({ length: columns }, (_, i) => (i < filled ? '5' : '')).join(',');
    const text = await loadText(Buffer.from([header, ...Array<string>(10_000).fill(row)].join('\n')));
    expect(text.split('\n').at(-1)).toMatch(/^0 long question .*: 5/);
  });

  it('keeps the first row when it is the only one', async () => {
    expect(await loadText(Buffer.from('Alice,Paris'))).toBe('Alice | Paris');
  });
});
