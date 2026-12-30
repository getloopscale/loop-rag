/**
 * Recursive character chunker.
 *
 * Algorithm adapted from langchain's `RecursiveCharacterTextSplitter` (MIT).
 * Reference Python ancestor used during R1.2 discovery:
 *   `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py`
 *   lines 1219-1764 (RecursiveCharacterTextSplitter), 421-619 (TextSplitter ABC),
 *   lines 502-546 (_merge_splits sliding window with overlap).
 *
 * Per plan r1-2-chunkers v1.1 ADRs:
 *  - D1: single `Chunker<LoadedChunk>` interface, factory function.
 *  - D4: emits `ChunkedFragment` (intermediate type) not R0.1 `Chunk`.
 *  - D7: default `chunkSize=256, chunkOverlap=32` for embedding-context budget.
 *  - EC-4 (MUST FIX): throws when input mixes multiple sourceUris (fail-fast).
 *  - EC-6 (SHOULD TEST): emits chunks with `oversize_atomic = true` when a
 *    single token-budget-overflow chunk cannot be split further.
 *  - EC-10 (DOCUMENT): MVP joins entire input stream into a single string
 *    before splitting (simpler than streaming windowed merge); revisit when
 *    100MB+ docs are measured.
 */

import type { LoadedChunk } from '../loaders/types.js';

import { ChunkerError, type ChunkOptions, type ChunkedFragment, type Chunker, type Tokenizer } from './types.js';

/** Default separator hierarchy: paragraph → line → word → char. */
const DEFAULT_SEPARATORS: readonly string[] = ['\n\n', '\n', ' ', ''];

export interface RecursiveCharacterChunkerOptions {
  tokenizer: Tokenizer;
  /** Max tokens per chunk. Default 256 per ADR D7. */
  chunkSize?: number;
  /** Overlap in tokens between adjacent chunks. Default 32 per ADR D7.
   * MUST be strictly less than chunkSize (equal would loop infinitely). */
  chunkOverlap?: number;
  /** Override separator hierarchy. Default `['\n\n', '\n', ' ', '']`. */
  separators?: readonly string[];
}

interface InternalOptions {
  tokenizer: Tokenizer;
  chunkSize: number;
  chunkOverlap: number;
  separators: readonly string[];
}

function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Splits text by the given separator. Empty separator splits to single
 * characters (matches langchain semantics). */
function splitByRaw(text: string, separator: string): string[] {
  if (separator === '') return Array.from(text);
  return text.split(new RegExp(escapeForRegex(separator)));
}

/** Whether a piece has headings and nothing else. Such a passage says nothing, and takes a place in the search. */
const isOnlyHeadings = (piece: string): boolean =>
  piece.trim() !== '' && piece.split('\n').every((line) => line.trim() === '' || /^#{1,6}\s+\S/u.test(line));

/** Takes the headings at the end of `pieces` that go with the text after them, up to a passage of them. */
function takeLastHeadings(pieces: string[], opts: InternalOptions): string[] {
  const taken: string[] = [];
  let total = 0;
  for (let last = pieces.at(-1); last !== undefined && isOnlyHeadings(last); last = pieces.at(-1)) {
    total += opts.tokenizer.encode(last).length;
    if (total > opts.chunkSize) break;
    taken.unshift(last);
    pieces.pop();
  }
  return taken;
}

/** Adds to `chunks`, except headings at the end of a text, which go with the passage before them. */
function addChunks(chunks: string[], added: readonly string[], separator: string): void {
  chunks.push(...added);
  const last = chunks.at(-1);
  const before = chunks.at(-2);
  if (last !== undefined && before !== undefined && isOnlyHeadings(last) && !isOnlyHeadings(before)) {
    chunks.splice(-2, 2, before + separator + last);
  }
}

/** Sliding-window merge with overlap. Mirrors r2r `_merge_splits` (text.py
 * lines 502-546). Length function is token count via injected tokenizer. */
function mergeSplits(
  splits: string[],
  separator: string,
  opts: InternalOptions,
): string[] {
  const { tokenizer, chunkSize, chunkOverlap } = opts;
  const sepLen = tokenizer.encode(separator).length;
  const out: string[] = [];
  let current: string[] = [];
  let total = 0;
  for (const piece of splits) {
    const pieceLen = tokenizer.encode(piece).length;
    if (
      total + pieceLen + (current.length > 0 ? sepLen : 0) > chunkSize &&
      // Headings go over the size rather than without their text.
      (isOnlyHeadings(piece) || !current.every(isOnlyHeadings))
    ) {
      if (current.length > 0) {
        out.push(current.join(separator));
        // Maintain overlap: pop from front until total cumulative drops to
        // <= chunkOverlap OR adding the next piece still overflows.
        while (
          total > chunkOverlap ||
          (total + pieceLen + (current.length > 0 ? sepLen : 0) > chunkSize &&
            total > 0)
        ) {
          const head = current[0];
          if (head === undefined) break;
          total -= tokenizer.encode(head).length + (current.length > 1 ? sepLen : 0);
          current = current.slice(1);
        }
      }
    }
    current.push(piece);
    total += pieceLen + (current.length > 1 ? sepLen : 0);
  }
  if (current.length > 0) {
    out.push(current.join(separator));
  }
  return out;
}

function recursiveSplit(
  text: string,
  separators: readonly string[],
  opts: InternalOptions,
): string[] {
  const finalChunks: string[] = [];
  let separator = separators[separators.length - 1] ?? '';
  let newSeparators: readonly string[] = [];
  for (let i = 0; i < separators.length; i++) {
    const candidate = separators[i] ?? '';
    if (candidate === '') {
      separator = candidate;
      break;
    }
    if (new RegExp(escapeForRegex(candidate)).test(text)) {
      separator = candidate;
      newSeparators = separators.slice(i + 1);
      break;
    }
  }
  const splits = splitByRaw(text, separator);
  let goodSplits: string[] = [];
  for (const s of splits) {
    if (opts.tokenizer.encode(s).length < opts.chunkSize) {
      goodSplits.push(s);
    } else {
      const headings = takeLastHeadings(goodSplits, opts);
      if (goodSplits.length > 0) {
        finalChunks.push(...mergeSplits(goodSplits, separator, opts));
        goodSplits = [];
      }
      const before = finalChunks.length;
      if (newSeparators.length === 0) {
        // Leaf — accept the oversized split as-is; will be flagged
        // oversize_atomic at emit time.
        finalChunks.push(s);
      } else {
        finalChunks.push(...recursiveSplit(s, newSeparators, opts));
      }
      if (headings.length > 0) {
        finalChunks[before] = [...headings, finalChunks[before] ?? ''].join(separator);
      }
    }
  }
  if (goodSplits.length > 0) {
    addChunks(finalChunks, mergeSplits(goodSplits, separator, opts), separator);
  }
  return finalChunks;
}

/**
 * A contiguous run of loaded chunks sharing one modality. ROADMAP-v2 M3: a
 * document can now be heterogeneous (text + table + image), so the chunker no
 * longer flattens everything into one modality. Chunks are grouped into
 * segments; each segment is concatenated + recursively split independently,
 * carrying its own `contentType`. A `table` chunk is ALWAYS its own segment so
 * two adjacent tables never merge and each table's `meta.table` survives.
 */
interface Segment {
  parts: string[];
  contentType: string | undefined;
  // #81 — the media track (audio|visual) this segment belongs to. A track change starts a
  // new segment (like a modality change) so audio and visual video chunks never merge and
  // the audio-vs-visual origin survives to the stored chunk.
  mediaTrack: 'audio' | 'visual' | undefined;
  pageNumber: number | undefined;
  headingPath: string[] | undefined;
  table: { rows: string[][]; columns?: string[] } | undefined;
}

interface CollectedInput {
  segments: Segment[];
  sourceUri: string | undefined;
}

async function collectInput(
  input: AsyncIterable<LoadedChunk>,
): Promise<CollectedInput> {
  const sourceUris = new Set<string>();
  const segments: Segment[] = [];
  let current: Segment | undefined;
  for await (const chunk of input) {
    sourceUris.add(chunk.meta.sourceUri);
    if (sourceUris.size > 1) {
      throw new ChunkerError(
        'multiple sourceUri in input — chunker requires single source per invocation',
        null,
        { uris: Array.from(sourceUris) },
      );
    }
    const contentType = chunk.meta.contentType;
    const mediaTrack = chunk.meta.mediaTrack;
    const hasTable = chunk.meta.table !== undefined;
    // Start a new segment when: no segment yet, THIS chunk is a table (atomic),
    // the PREVIOUS segment was a table (do not append to it), the modality changed,
    // OR the media track changed (#81 — audio vs visual video chunks must not merge).
    // A homogeneous stream (one contentType, one track, no tables) collapses to a
    // single segment ⇒ exactly the pre-M3 behavior (backward-compatible).
    const startNew =
      current === undefined ||
      hasTable ||
      current.table !== undefined ||
      current.contentType !== contentType ||
      current.mediaTrack !== mediaTrack;
    // NB: `|| current === undefined` is load-bearing for TS narrowing in the else branch.
    if (startNew || current === undefined) {
      current = {
        parts: [],
        contentType,
        mediaTrack,
        pageNumber: chunk.meta.pageNumber,
        headingPath: chunk.meta.headingPath,
        table: chunk.meta.table,
      };
      segments.push(current);
    } else {
      if (current.pageNumber === undefined) current.pageNumber = chunk.meta.pageNumber;
      if (current.headingPath === undefined) current.headingPath = chunk.meta.headingPath;
    }
    current.parts.push(chunk.text);
  }
  return { segments, sourceUri: sourceUris.values().next().value };
}

export function createRecursiveCharacterChunker(
  options: RecursiveCharacterChunkerOptions,
): Chunker {
  const chunkSize = options.chunkSize ?? 256;
  const chunkOverlap = options.chunkOverlap ?? 32;
  if (chunkOverlap >= chunkSize) {
    throw new ChunkerError(
      'chunkOverlap must be strictly less than chunkSize',
      null,
      { chunkSize, chunkOverlap },
    );
  }
  const internal: InternalOptions = {
    tokenizer: options.tokenizer,
    chunkSize,
    chunkOverlap,
    separators: options.separators ?? DEFAULT_SEPARATORS,
  };

  return {
    async *chunk(
      input: AsyncIterable<LoadedChunk>,
      opts?: ChunkOptions,
    ): AsyncIterable<ChunkedFragment> {
      const { segments, sourceUri } = await collectInput(input);
      const resolvedSourceUri = opts?.sourceUri ?? sourceUri ?? 'memory://buffer';
      let chunkIndex = 0;
      for (const segment of segments) {
        const text = segment.parts.join('\n\n');
        if (text.length === 0) continue;
        const pieces = recursiveSplit(text, internal.separators, internal);
        let firstInSegment = true;
        for (const piece of pieces) {
          if (piece.length === 0) continue;
          const tokenCount = internal.tokenizer.encode(piece).length;
          const fragment: ChunkedFragment = {
            text: piece,
            tokenCount,
            meta: {
              sourceUri: resolvedSourceUri,
              chunkIndex,
              ...(segment.pageNumber !== undefined ? { pageNumber: segment.pageNumber } : {}),
              ...(segment.headingPath !== undefined ? { headingPath: segment.headingPath } : {}),
              ...(segment.contentType !== undefined ? { contentType: segment.contentType } : {}),
              // #81 — the media track rides every fragment of the segment (audio|visual).
              ...(segment.mediaTrack !== undefined ? { mediaTrack: segment.mediaTrack } : {}),
              // D2 — the structured grid rides only the FIRST fragment of a table segment.
              ...(segment.table !== undefined && firstInSegment ? { table: segment.table } : {}),
              ...(tokenCount > internal.chunkSize ? { oversize_atomic: true } : {}),
            },
          };
          firstInSegment = false;
          chunkIndex++;
          yield fragment;
        }
      }
    },
  };
}
