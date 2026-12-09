/**
 * Public barrel for `looprag-core/chunkers`.
 *
 * Per plan r1-2-chunkers v1.1 ADR D1 + Recommendation 11.
 *
 * Consumers import factory functions and the public contract types:
 *
 *   import {
 *     createTiktokenTokenizer,
 *     createRecursiveCharacterChunker,
 *     createHeadingAwareChunker,
 *   } from 'looprag-core/chunkers';
 */

export { createTiktokenTokenizer } from './tiktoken-tokenizer.js';
export type { TiktokenTokenizerOptions } from './tiktoken-tokenizer.js';

export { createRecursiveCharacterChunker } from './recursive-character-chunker.js';
export type { RecursiveCharacterChunkerOptions } from './recursive-character-chunker.js';

export { createHeadingAwareChunker } from './heading-aware-chunker.js';
export type { HeadingAwareChunkerOptions } from './heading-aware-chunker.js';

export type {
  Chunker,
  Tokenizer,
  ChunkedFragment,
  ChunkedFragmentMeta,
  ChunkOptions,
} from './types.js';
export { ChunkerError } from './types.js';
