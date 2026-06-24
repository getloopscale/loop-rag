import { describe, expect, it } from 'vitest';

import { createOfficeLoader } from './office-loader.js';
import { LoaderError } from './types.js';

async function collect(loader: { load: (b: Buffer) => AsyncIterable<{ text: string }> }, buf: Buffer) {
  const out: { text: string }[] = [];
  for await (const c of loader.load(buf)) out.push(c);
  return out;
}

describe('createOfficeLoader', () => {
  it('yields a single chunk with the extracted text (injected parse seam)', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve('LOOPKNOWLEDGE_FIXTURE_OK body') });
    const chunks = await collect(loader, Buffer.from('fake-docx-bytes'));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
  });

  it('yields no chunk when the extracted text is empty', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve('   ') });
    const chunks = await collect(loader, Buffer.from('x'));
    expect(chunks).toHaveLength(0);
  });

  it('sets sourceUri from opts', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.resolve('hello') });
    const out = [];
    for await (const c of loader.load(Buffer.from('x'), { sourceUri: 'file:///d.docx' })) {
      out.push(c);
    }
    expect(out[0]!.meta.sourceUri).toBe('file:///d.docx');
  });

  it('wraps a parse error in LoaderError', async () => {
    const loader = createOfficeLoader({ parse: () => Promise.reject(new Error('corrupt zip')) });
    await expect(collect(loader, Buffer.from('x'))).rejects.toBeInstanceOf(LoaderError);
  });
});
