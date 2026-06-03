import { describe, expect, it } from 'vitest';

import * as chunkersBarrel from '../index.js';

describe('@usetheo/rag/chunkers barrel (T4.1)', () => {
  it('exports the 3 factory functions', () => {
    expect(typeof chunkersBarrel.createTiktokenTokenizer).toBe('function');
    expect(typeof chunkersBarrel.createRecursiveCharacterChunker).toBe(
      'function',
    );
    expect(typeof chunkersBarrel.createHeadingAwareChunker).toBe('function');
  });

  it('exports the ChunkerError class', () => {
    expect(typeof chunkersBarrel.ChunkerError).toBe('function');
    const err = new chunkersBarrel.ChunkerError('test');
    expect(err).toBeInstanceOf(chunkersBarrel.ChunkerError);
    expect(err).toBeInstanceOf(Error);
  });
});
