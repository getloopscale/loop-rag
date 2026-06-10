/**
 * T1.2 RED tests for `chunkStage` extracted closure.
 *
 * Plan: `r4-api-worker-pipeline-wiring` v1.1 T1.2.
 */
import { describe, expect, it } from 'vitest';

import type { ChunkedFragment, Chunker } from '../../../chunkers/types.js';
import type { LoadedChunk } from '../../../loaders/types.js';

import { chunkStage } from '../chunk-stage.js';
import type { ParsedDoc } from '../types.js';

function makeStubChunker(fragments: ChunkedFragment[]): Chunker<unknown> {
  return {
    chunk: async function* () {
      for (const f of fragments) yield f;
    },
  };
}

function emptyParsed(sourceUri = 'memory://buf'): ParsedDoc {
  const loaded: AsyncIterable<LoadedChunk> = {
    async *[Symbol.asyncIterator](): AsyncIterator<LoadedChunk> {
      // no chunks
    },
  };
  return { loaded, sourceUri };
}

describe('chunkStage', () => {
  it('materializes ChunkedFragment[] via collectChunks', async () => {
    const fragments: ChunkedFragment[] = [
      { text: 'a', meta: { sourceUri: 's', chunkIndex: 0 }, tokenCount: 1 },
      { text: 'b', meta: { sourceUri: 's', chunkIndex: 1 }, tokenCount: 1 },
    ];
    const chunker = makeStubChunker(fragments);

    const result = await chunkStage({ chunker }, emptyParsed());

    expect(result.fragments).toHaveLength(2);
    expect(result.fragments[0]?.text).toBe('a');
    expect(result.fragments[1]?.text).toBe('b');
  });

  it('with zero-fragment chunker returns empty fragments array (no throw)', async () => {
    const chunker = makeStubChunker([]);
    const result = await chunkStage({ chunker }, emptyParsed());
    expect(result.fragments).toEqual([]);
  });

  it('preserves sourceUri from ParsedDoc', async () => {
    const chunker = makeStubChunker([]);
    const result = await chunkStage({ chunker }, emptyParsed('https://example.com/doc.md'));
    expect(result.sourceUri).toBe('https://example.com/doc.md');
  });
});
