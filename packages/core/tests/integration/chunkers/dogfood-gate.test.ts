import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createHeadingAwareChunker } from '../../../src/domain/chunkers/heading-aware-chunker.js';
import { createRecursiveCharacterChunker } from '../../../src/domain/chunkers/recursive-character-chunker.js';
import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';
import { createRemarkMdLoader } from '../../../src/domain/loaders/remark-md-loader.js';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import { collect } from '../_helpers/collect.js';

const MEDIUM_MD_PATH = 'tests/integration/chunkers/fixtures/medium.md';
const CHUNK_SIZE = 256;

async function* fromString(text: string): AsyncIterable<LoadedChunk> {
  yield { text, meta: { sourceUri: `file://${MEDIUM_MD_PATH}`, chunkIndex: 0 } };
}

async function* fromLoaded(items: LoadedChunk[]): AsyncIterable<LoadedChunk> {
  for (const i of items) yield i;
}

describe('R1.2 slice dogfood gate (T5.1) — medium.md', () => {
  it('dogfood gate recursive chunks_within_token_budget >= 0.99 for medium.md', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const text = await readFile(MEDIUM_MD_PATH, 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(text)));
    const total = chunks.length;
    const inBudget = chunks.filter((c) => c.tokenCount <= CHUNK_SIZE).length;
    const ratio = total === 0 ? 0 : inBudget / total;
    expect(ratio).toBeGreaterThanOrEqual(0.99);
    tokenizer.dispose?.();
  });

  it('dogfood gate recursive chunk_count_recursive_5_to_15 for medium.md', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const text = await readFile(MEDIUM_MD_PATH, 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(text)));
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunks.length).toBeLessThanOrEqual(15);
    tokenizer.dispose?.();
  });

  it('dogfood gate heading_aware chunks_within_token_budget >= 0.99 for medium.md', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile(MEDIUM_MD_PATH);
    const loaded = await collect(createRemarkMdLoader().load(buf));
    const out = await collect(chunker.chunk(fromLoaded(loaded)));
    const total = out.length;
    const inBudget = out.filter((c) => c.tokenCount <= CHUNK_SIZE).length;
    const ratio = total === 0 ? 0 : inBudget / total;
    expect(ratio).toBeGreaterThanOrEqual(0.99);
    tokenizer.dispose?.();
  });

  it('dogfood gate heading_aware chunk_count_heading_aware_3_to_20 for medium.md', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createHeadingAwareChunker({ tokenizer });
    const buf = await readFile(MEDIUM_MD_PATH);
    const loaded = await collect(createRemarkMdLoader().load(buf));
    const out = await collect(chunker.chunk(fromLoaded(loaded)));
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(out.length).toBeLessThanOrEqual(20);
    tokenizer.dispose?.();
  });

  it('dogfood gate oversize_atomic_chunks_count == 0 for medium.md (Recursive)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const text = await readFile(MEDIUM_MD_PATH, 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(text)));
    const atomic = chunks.filter((c) => c.meta.oversize_atomic === true).length;
    expect(atomic).toBe(0);
    tokenizer.dispose?.();
  });
});
