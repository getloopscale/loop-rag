import { describe, expect, it, expectTypeOf } from 'vitest';

import type {
  Chunker,
  ChunkedFragment,
  ChunkedFragmentMeta,
  ChunkOptions,
  Tokenizer,
} from '../types.js';
import { ChunkerError } from '../types.js';

import type { LoadedChunk } from '../../loaders/types.js';

describe('R1.2 chunker types (T1.1)', () => {
  it('Chunker default TIn is LoadedChunk per ADR D1', () => {
    expectTypeOf<Chunker>().toEqualTypeOf<Chunker<LoadedChunk>>();
  });

  it('ChunkedFragment carries text + tokenCount + meta per ADR D4', () => {
    const sample: ChunkedFragment = {
      text: 'hello',
      tokenCount: 1,
      meta: { sourceUri: 'memory://test', chunkIndex: 0 },
    };
    expect(sample.text).toBe('hello');
    expect(sample.tokenCount).toBe(1);
    expect(sample.meta.chunkIndex).toBe(0);
  });

  it('ChunkedFragmentMeta supports oversize_atomic flag per EC-6', () => {
    const meta: ChunkedFragmentMeta = {
      sourceUri: 'memory://test',
      chunkIndex: 0,
      oversize_atomic: true,
    };
    expect(meta.oversize_atomic).toBe(true);
  });

  it('Tokenizer.dispose is optional per ADR D6', () => {
    const fakeNoDispose: Tokenizer = {
      encode: () => [],
      decode: () => '',
    };
    expect(fakeNoDispose.dispose).toBeUndefined();
  });

  it('ChunkOptions allows sourceUri override', () => {
    const opts: ChunkOptions = { sourceUri: 'file:///tmp/x.md' };
    expect(opts.sourceUri).toBe('file:///tmp/x.md');
  });

  it('ChunkerError preserves cause and structured context (Inquebrável Rule 8)', () => {
    const root = new Error('underlying');
    const err = new ChunkerError('something broke', root, { reason: 'test' });
    expect(err.name).toBe('ChunkerError');
    expect(err.message).toBe('something broke');
    expect(err.cause).toBe(root);
    expect(err.context).toEqual({ reason: 'test' });
    expect(err).toBeInstanceOf(Error);
  });

  it('ChunkerError accepts undefined cause + context', () => {
    const err = new ChunkerError('only message');
    expect(err.cause).toBeUndefined();
    expect(err.context).toBeUndefined();
  });
});
