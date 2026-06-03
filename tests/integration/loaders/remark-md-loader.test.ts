import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createRemarkMdLoader } from '../../../src/loaders/remark-md-loader.js';
import type { LoadedChunk } from '../../../src/loaders/types.js';
import { fixturePath } from '../_helpers/fixtures.js';

async function collect(iter: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('RemarkMdLoader (T1.3)', () => {
  it('loads md fixture into >= 1 chunks', async () => {
    const buf = await readFile(fixturePath('md/recipe.md'));
    const chunks = await collect(createRemarkMdLoader().load(buf));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('extracted chunks contain real content from the markdown source', async () => {
    const buf = await readFile(fixturePath('md/recipe.md'));
    const chunks = await collect(createRemarkMdLoader().load(buf));
    const allText = chunks.map((c) => c.text).join(' ');
    expect(allText).toContain('polvilho azedo');
  });

  it('propagates headingPath up to the H2 section the content lives under', async () => {
    const buf = await readFile(fixturePath('md/recipe.md'));
    const chunks = await collect(createRemarkMdLoader().load(buf));
    const ingredientChunk = chunks.find((c) =>
      c.text.includes('polvilho azedo'),
    );
    expect(ingredientChunk).toBeDefined();
    expect(ingredientChunk?.meta.headingPath).toEqual([
      'Pão de queijo',
      'Ingredientes',
    ]);
  });

  it('empty input yields 0 chunks (not an error)', async () => {
    const chunks = await collect(createRemarkMdLoader().load(Buffer.alloc(0)));
    expect(chunks).toHaveLength(0);
  });

  it('opts.sourceUri overrides default', async () => {
    const buf = await readFile(fixturePath('md/recipe.md'));
    const chunks = await collect(
      createRemarkMdLoader().load(buf, { sourceUri: 'file:///tmp/r.md' }),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('file:///tmp/r.md');
  });

  it('preserves headingPath across H1→H3 depth jump (nested-headings.md)', async () => {
    const buf = await readFile(fixturePath('md/nested-headings.md'));
    const chunks = await collect(createRemarkMdLoader().load(buf));
    const h3Chunk = chunks.find((c) =>
      c.meta.headingPath?.includes('Skip H2 — depth jump'),
    );
    expect(h3Chunk).toBeDefined();
    expect(h3Chunk?.meta.headingPath).toEqual(['Top', 'Skip H2 — depth jump']);
  });
});
