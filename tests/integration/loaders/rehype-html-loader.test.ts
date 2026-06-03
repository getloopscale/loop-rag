import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createRehypeHtmlLoader } from '../../../src/loaders/rehype-html-loader.js';
import type { LoadedChunk } from '../../../src/loaders/types.js';
import { fixturePath } from '../_helpers/fixtures.js';

async function collect(iter: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('RehypeHtmlLoader (T1.4)', () => {
  it('loads html fixture into >= 1 chunks', async () => {
    const buf = await readFile(fixturePath('html/article.html'));
    const chunks = await collect(createRehypeHtmlLoader().load(buf));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('extracted chunks contain real content from <h1> and <p>', async () => {
    const buf = await readFile(fixturePath('html/article.html'));
    const chunks = await collect(createRehypeHtmlLoader().load(buf));
    const allText = chunks.map((c) => c.text).join(' ');
    expect(allText).toContain('This paragraph survives extraction.');
    expect(allText).toContain('Final paragraph.');
  });

  it('script content is excluded from every chunk', async () => {
    const buf = await readFile(fixturePath('html/article.html'));
    const chunks = await collect(createRehypeHtmlLoader().load(buf));
    const allText = chunks.map((c) => c.text).join(' ');
    expect(allText).not.toContain("alert('this should be stripped')");
  });

  it('empty input yields 0 chunks (not an error)', async () => {
    const chunks = await collect(createRehypeHtmlLoader().load(Buffer.alloc(0)));
    expect(chunks).toHaveLength(0);
  });

  it('opts.sourceUri overrides default', async () => {
    const buf = await readFile(fixturePath('html/article.html'));
    const chunks = await collect(
      createRehypeHtmlLoader().load(buf, { sourceUri: 'file:///tmp/a.html' }),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('file:///tmp/a.html');
  });

  it('strips all script/style/noscript content from script-tag.html', async () => {
    const buf = await readFile(fixturePath('html/script-tag.html'));
    const chunks = await collect(createRehypeHtmlLoader().load(buf));
    const allText = chunks.map((c) => c.text).join(' ');
    const allHeadings = chunks.flatMap((c) => c.meta.headingPath ?? []);
    // Stripped content must never appear in any chunk text
    expect(allText).not.toContain('console.log');
    expect(allText).not.toContain('"secret"');
    expect(allText).not.toContain('color: red');
    expect(allText).not.toContain('fallback');
    // Visible <p> body lands in chunk text; <h1> title lands in headingPath metadata
    expect(allText).toContain('Visible paragraph.');
    expect(allHeadings).toContain('Title');
  });
});
