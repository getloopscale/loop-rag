import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOcrLoader } from './ocr-loader.js';

async function collect(loader: { load: (b: Buffer) => AsyncIterable<{ text: string }> }, buf: Buffer) {
  const out: { text: string }[] = [];
  for await (const c of loader.load(buf)) out.push(c);
  return out;
}

describe('createOcrLoader', () => {
  let errSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('yields one chunk with the OCR text (injected recognize seam)', async () => {
    const loader = createOcrLoader({ recognize: () => Promise.resolve('LOOPKNOWLEDGE_FIXTURE_OK scanned') });
    const chunks = await collect(loader, Buffer.from('png-bytes'));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
  });

  it('is best-effort: a recognize failure yields no chunk and does NOT throw', async () => {
    const loader = createOcrLoader({ recognize: () => Promise.reject(new Error('unreadable image')) });
    const chunks = await collect(loader, Buffer.from('bad'));
    expect(chunks).toHaveLength(0);
    expect(errSpy).toHaveBeenCalled(); // stderr warning emitted (best-effort)
  });

  it('yields no chunk for empty OCR text', async () => {
    const loader = createOcrLoader({ recognize: () => Promise.resolve('   ') });
    const chunks = await collect(loader, Buffer.from('blank'));
    expect(chunks).toHaveLength(0);
  });

  it('tags the emitted chunk contentType="image" (ROADMAP-v2 M0)', async () => {
    const loader = createOcrLoader({ recognize: () => Promise.resolve('scanned words') });
    const out: { text: string; meta: { contentType?: string } }[] = [];
    for await (const c of loader.load(Buffer.from('png-bytes'))) {
      out.push(c as { text: string; meta: { contentType?: string } });
    }
    expect(out).toHaveLength(1);
    expect(out[0]!.meta.contentType).toBe('image');
  });
});
