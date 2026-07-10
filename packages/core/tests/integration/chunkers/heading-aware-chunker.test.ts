import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createHeadingAwareChunker } from '../../../src/domain/chunkers/heading-aware-chunker.js';
import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';
import { createRemarkMdLoader } from '../../../src/domain/loaders/remark-md-loader.js';
import { createRehypeHtmlLoader } from '../../../src/domain/loaders/rehype-html-loader.js';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import { collect } from '../_helpers/collect.js';
import { fixturePath } from '../_helpers/fixtures.js';

async function* fromLoaded(items: LoadedChunk[]): AsyncIterable<LoadedChunk> {
  for (const i of items) yield i;
}

describe('createHeadingAwareChunker (T3.1)', () => {
  it('groups consecutive LoadedChunks with same headingPath into one fragment', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const input: LoadedChunk[] = [
      {
        text: 'para A',
        meta: { sourceUri: 'memory://test', chunkIndex: 0, headingPath: ['H1', 'H2'] },
      },
      {
        text: 'para B',
        meta: { sourceUri: 'memory://test', chunkIndex: 1, headingPath: ['H1', 'H2'] },
      },
    ];
    const out = await collect(chunker.chunk(fromLoaded(input)));
    expect(out).toHaveLength(1);
    expect(out[0]?.text).toContain('para A');
    expect(out[0]?.text).toContain('para B');
    expect(out[0]?.meta.headingPath).toEqual(['H1', 'H2']);
    tokenizer.dispose?.();
  });

  it('propagates LoadedChunk.meta.contentType to every emitted fragment (ROADMAP-v2 M0)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const input: LoadedChunk[] = [
      {
        text: 'para A',
        meta: { sourceUri: 'memory://img', chunkIndex: 0, headingPath: ['H1'], contentType: 'image' },
      },
      {
        text: 'para B',
        meta: { sourceUri: 'memory://img', chunkIndex: 1, headingPath: ['H2'], contentType: 'image' },
      },
    ];
    const out = await collect(chunker.chunk(fromLoaded(input)));
    expect(out.length).toBeGreaterThan(0);
    for (const f of out) expect(f.meta.contentType).toBe('image');
    tokenizer.dispose?.();
  });

  it('preserves heading hierarchy in emitted fragments', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile(fixturePath('md/recipe.md'));
    const loaded = await collect(createRemarkMdLoader().load(buf));
    const fragments = await collect(chunker.chunk(fromLoaded(loaded)));
    const ingredientFragment = fragments.find((f) =>
      f.text.includes('polvilho azedo'),
    );
    expect(ingredientFragment).toBeDefined();
    expect(ingredientFragment?.meta.headingPath).toEqual([
      'Pão de queijo',
      'Ingredientes',
    ]);
    tokenizer.dispose?.();
  });

  it('splits oversize group via recursive delegation and propagates headingPath', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({
      tokenizer,
      chunkSize: 20,
      chunkOverlap: 4,
    });
    const big = Array.from(
      { length: 30 },
      (_, i) => `line ${i} with some words to inflate token count`,
    ).join('\n');
    const input: LoadedChunk[] = [
      {
        text: big,
        meta: { sourceUri: 'memory://test', chunkIndex: 0, headingPath: ['Big Section'] },
      },
    ];
    const out = await collect(chunker.chunk(fromLoaded(input)));
    expect(out.length).toBeGreaterThanOrEqual(2);
    for (const fragment of out) {
      expect(fragment.meta.headingPath).toEqual(['Big Section']);
      if (!fragment.meta.oversize_atomic) {
        expect(fragment.tokenCount).toBeLessThanOrEqual(20);
      }
    }
    tokenizer.dispose?.();
  });

  it('works end-to-end with RehypeHtmlLoader (cross-format via R1.1 contract)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile(fixturePath('html/article.html'));
    const loaded = await collect(createRehypeHtmlLoader().load(buf));
    const out = await collect(chunker.chunk(fromLoaded(loaded)));
    expect(out.length).toBeGreaterThanOrEqual(1);
    const allText = out.map((c) => c.text).join(' ');
    expect(allText).toContain('This paragraph survives extraction.');
    tokenizer.dispose?.();
  });

  it('undefined headingPath falls through (single-source TXT-like input still chunks)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const input: LoadedChunk[] = [
      {
        text: 'flat content with no heading metadata',
        meta: { sourceUri: 'memory://test', chunkIndex: 0 },
      },
    ];
    const out = await collect(chunker.chunk(fromLoaded(input)));
    expect(out).toHaveLength(1);
    expect(out[0]?.meta.headingPath).toBeUndefined();
    tokenizer.dispose?.();
  });

  it('EC-8: undefined headingPath then ["A"] are DIFFERENT groups (NOT merged)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const input: LoadedChunk[] = [
      { text: 'lead-in', meta: { sourceUri: 'memory://test', chunkIndex: 0 } },
      {
        text: 'after first heading',
        meta: { sourceUri: 'memory://test', chunkIndex: 1, headingPath: ['Title'] },
      },
    ];
    const out = await collect(chunker.chunk(fromLoaded(input)));
    expect(out).toHaveLength(2);
    expect(out[0]?.meta.headingPath).toBeUndefined();
    expect(out[1]?.meta.headingPath).toEqual(['Title']);
  });

  it('medium.md fixture passed through RemarkMd → HeadingAware emits 3-20 fragments (R1.2 gate)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile('tests/integration/chunkers/fixtures/medium.md');
    const loaded = await collect(createRemarkMdLoader().load(buf));
    const out = await collect(chunker.chunk(fromLoaded(loaded)));
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(out.length).toBeLessThanOrEqual(20);
    tokenizer.dispose?.();
  });

  it('all emitted fragments respect token budget (non-atomic) on medium.md via HeadingAware', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile('tests/integration/chunkers/fixtures/medium.md');
    const loaded = await collect(createRemarkMdLoader().load(buf));
    const out = await collect(chunker.chunk(fromLoaded(loaded)));
    for (const f of out) {
      if (f.meta.oversize_atomic) continue;
      expect(f.tokenCount).toBeLessThanOrEqual(256);
    }
    tokenizer.dispose?.();
  });
});
