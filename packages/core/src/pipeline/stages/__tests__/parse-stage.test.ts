/**
 * T1.1 RED tests for `parseStage` extracted closure.
 *
 * Plan: `r4-api-worker-pipeline-wiring` v1.1 T1.1.
 */
import { describe, expect, it, vi } from 'vitest';

import type { LoadedChunk, Loader } from '../../../loaders/types.js';

import { parseStage } from '../parse-stage.js';

function makeStubLoader(chunks: LoadedChunk[]): Loader<unknown> {
  return {
    load: vi.fn(async function* () {
      for (const c of chunks) yield c;
    }),
  };
}

describe('parseStage', () => {
  it('delegates to deps.loader.load with input.source', async () => {
    const chunk: LoadedChunk = {
      text: 'hello',
      meta: { sourceUri: 'memory://buf', chunkIndex: 0 },
    };
    const loader = makeStubLoader([chunk]);

    const result = await parseStage({ loader }, { source: 'hello' });

    // The Loader's load is invoked exactly with the source we passed.
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(loader.load).toHaveBeenCalledWith('hello');
    // Result carries an AsyncIterable<LoadedChunk> envelope.
    const collected: LoadedChunk[] = [];
    for await (const c of result.loaded) collected.push(c);
    expect(collected).toEqual([chunk]);
  });

  it('preserves AsyncIterable shape (does NOT collect upstream)', async () => {
    // The loader yields lazily; parseStage must not iterate during call.
    let iterated = 0;
    const lazyLoader: Loader<unknown> = {
      load: (): AsyncIterable<LoadedChunk> => ({
        [Symbol.asyncIterator](): AsyncIterator<LoadedChunk> {
          return {
            async next(): Promise<IteratorResult<LoadedChunk>> {
              iterated += 1;
              if (iterated > 1) return { value: undefined as never, done: true };
              return {
                value: { text: 'lazy', meta: { sourceUri: 's', chunkIndex: 0 } },
                done: false,
              };
            },
          };
        },
      }),
    };

    const result = await parseStage({ loader: lazyLoader }, { source: 'x' });

    // parseStage returned BEFORE the iterable was consumed.
    expect(iterated).toBe(0);

    // Now consuming actually iterates.
    const collected: LoadedChunk[] = [];
    for await (const c of result.loaded) collected.push(c);
    expect(iterated).toBeGreaterThan(0);
    expect(collected).toHaveLength(1);
  });

  it('sourceUri defaults to "pipeline:inline" when input.sourceUri is undefined', async () => {
    const loader = makeStubLoader([]);
    const result = await parseStage({ loader }, { source: 'x' });
    expect(result.sourceUri).toBe('pipeline:inline');
  });

  it('sourceUri echoes input.sourceUri when provided', async () => {
    const loader = makeStubLoader([]);
    const result = await parseStage(
      { loader },
      { source: 'x', sourceUri: 'https://example.com/doc.md' },
    );
    expect(result.sourceUri).toBe('https://example.com/doc.md');
  });
});
