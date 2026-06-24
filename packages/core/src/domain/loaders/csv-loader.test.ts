import { describe, expect, it } from 'vitest';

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
    expect(text).toContain('LOOPKNOWLEDGE'.slice(0, 0) + 'Alice');
    expect(text).toContain('Paris');
    expect(text).toContain('Bob | Berlin');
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
});
