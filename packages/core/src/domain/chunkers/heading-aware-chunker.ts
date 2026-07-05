/**
 * Heading-aware chunker.
 *
 * Per plan r1-2-chunkers v1.1 ADR D2: consumes upstream `LoadedChunk.meta.headingPath`
 * directly — NO markdown or HTML reparsing. The cross-format guarantee comes from
 * R1.1's section-walk helper, which both remark-md and rehype-html loaders share.
 *
 * Algorithm:
 *  1. Group consecutive input chunks by their `meta.headingPath` signature
 *     (deep-equal on `string[]`; `undefined` and `[]` and `["A"]` are all distinct
 *     keys per EC-8).
 *  2. For each group, join the chunks' text and count tokens.
 *  3. If the joined token count fits the budget, emit one `ChunkedFragment` carrying
 *     the group's `headingPath`.
 *  4. Otherwise, delegate to `RecursiveCharacterChunker` and propagate the
 *     `headingPath` to each sub-fragment so heading hierarchy is preserved through
 *     splits.
 */

import type { LoadedChunk } from '../loaders/types.js';

import { createRecursiveCharacterChunker } from './recursive-character-chunker.js';
import type {
  ChunkOptions,
  ChunkedFragment,
  Chunker,
  Tokenizer,
} from './types.js';

export interface HeadingAwareChunkerOptions {
  tokenizer: Tokenizer;
  /** Max tokens per emitted fragment. Default 256 (same as RecursiveCharacter — ADR D7). */
  chunkSize?: number;
  /** Overlap in tokens used by the recursive fallback for oversize groups. Default 32. */
  chunkOverlap?: number;
  /** Separator hierarchy used by the recursive fallback. */
  separators?: readonly string[];
}

/** Distinct-key deep equality for `string[] | undefined` headingPath snapshots.
 * - `undefined` !== `[]`
 * - `["A"]` !== `["A", "B"]`
 * - Element comparison is strict string equality (no normalization). */
function headingPathEquals(
  a: string[] | undefined,
  b: string[] | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface Group {
  headingPath: string[] | undefined;
  sourceUri: string;
  pageNumber?: number;
  /** ROADMAP-v2 M0 — modality of the group's chunks (uniform per load). */
  contentType?: string;
  chunks: LoadedChunk[];
}

// eslint-disable-next-line @typescript-eslint/require-await -- AsyncIterable contract for the chunker requires async generator; this internal helper is sync.
async function* fromText(
  text: string,
  sourceUri: string,
): AsyncIterable<LoadedChunk> {
  yield { text, meta: { sourceUri, chunkIndex: 0 } };
}

export function createHeadingAwareChunker(
  options: HeadingAwareChunkerOptions,
): Chunker {
  const chunkSize = options.chunkSize ?? 256;
  const chunkOverlap = options.chunkOverlap ?? 32;
  const recursive = createRecursiveCharacterChunker({
    tokenizer: options.tokenizer,
    chunkSize,
    chunkOverlap,
    ...(options.separators !== undefined ? { separators: options.separators } : {}),
  });

  return {
    async *chunk(
      input: AsyncIterable<LoadedChunk>,
      opts?: ChunkOptions,
    ): AsyncIterable<ChunkedFragment> {
      let current: Group | null = null;
      const groups: Group[] = [];

      for await (const chunk of input) {
        if (
          current !== null &&
          headingPathEquals(current.headingPath, chunk.meta.headingPath) &&
          current.sourceUri === chunk.meta.sourceUri
        ) {
          current.chunks.push(chunk);
        } else {
          if (current !== null) groups.push(current);
          current = {
            headingPath: chunk.meta.headingPath,
            sourceUri: chunk.meta.sourceUri,
            ...(chunk.meta.pageNumber !== undefined
              ? { pageNumber: chunk.meta.pageNumber }
              : {}),
            ...(chunk.meta.contentType !== undefined
              ? { contentType: chunk.meta.contentType }
              : {}),
            chunks: [chunk],
          };
        }
      }
      if (current !== null) groups.push(current);

      let outIndex = 0;
      for (const group of groups) {
        const joined = group.chunks.map((c) => c.text).join('\n\n');
        if (joined.length === 0) continue;
        const tokenCount = options.tokenizer.encode(joined).length;
        if (tokenCount <= chunkSize) {
          const resolvedSourceUri = opts?.sourceUri ?? group.sourceUri;
          yield {
            text: joined,
            tokenCount,
            meta: {
              sourceUri: resolvedSourceUri,
              chunkIndex: outIndex,
              ...(group.pageNumber !== undefined
                ? { pageNumber: group.pageNumber }
                : {}),
              ...(group.headingPath !== undefined
                ? { headingPath: group.headingPath }
                : {}),
              ...(group.contentType !== undefined
                ? { contentType: group.contentType }
                : {}),
            },
          };
          outIndex++;
          continue;
        }
        // Oversize group — delegate to recursive chunker, propagate headingPath
        for await (const sub of recursive.chunk(
          fromText(joined, group.sourceUri),
          opts,
        )) {
          yield {
            text: sub.text,
            tokenCount: sub.tokenCount,
            meta: {
              sourceUri: sub.meta.sourceUri,
              chunkIndex: outIndex,
              ...(group.pageNumber !== undefined
                ? { pageNumber: group.pageNumber }
                : {}),
              ...(group.headingPath !== undefined
                ? { headingPath: group.headingPath }
                : {}),
              ...(group.contentType !== undefined
                ? { contentType: group.contentType }
                : {}),
              ...(sub.meta.oversize_atomic === true
                ? { oversize_atomic: true }
                : {}),
            },
          };
          outIndex++;
        }
      }
    },
  };
}
