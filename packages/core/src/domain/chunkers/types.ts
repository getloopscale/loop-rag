/**
 * Public chunker contract for `looprag-core/chunkers`.
 *
 * Per plan r1-2-chunkers v1.1 ADRs:
 *  - D1 (single `Chunker<TIn>` interface + 2 factory functions)
 *  - D2 (HeadingAwareChunker consumes LoadedChunk.meta.headingPath direct)
 *  - D3 (Tokenizer DIP — interface owns encode/decode contract)
 *  - D4 (`ChunkedFragment` intermediate type; R1.5 promotes to R0.1 Chunk schema)
 *  - D6 (Tokenizer lifecycle owned by caller; dispose() optional)
 *  - D7 (default chunkSize=256, chunkOverlap=32; strict overlap < size)
 */

import type { LoadedChunk } from '../loaders/types.js';

/** Token encoder/decoder interface. Implementations may be WASM (tiktoken)
 * or pure JS (js-tiktoken). Callers own the lifecycle and MUST call `dispose()`
 * when present to release WASM memory (`tiktoken.Tiktoken.free()`). */
export interface Tokenizer {
  /** Encode UTF-8 text into tokenizer-specific token IDs. */
  encode(text: string): number[];
  /** Decode token IDs back into UTF-8 text. */
  decode(tokens: number[]): string;
  /** Optional cleanup (WASM heap, native handles). Idempotent.
   *
   * After dispose, `encode` and `decode` MUST throw `ChunkerError`
   * (Unbreakable Rule 8: fail-loud over corrupt-silently). */
  dispose?(): void;
}

/** Per-fragment metadata. Extends R1.1 `LoadedChunkMeta` with token-count
 * and the `oversize_atomic` flag for chunks emitted at the leaf of the
 * separator hierarchy that still exceed `chunkSize` (EC-6 — e.g., a 3kB URL
 * with no whitespace). */
export interface ChunkedFragmentMeta {
  /** URI of the source (propagated from upstream `LoadedChunk.meta.sourceUri`). */
  sourceUri: string;
  /** Monotonic 0-based index within a single `chunk()` invocation. */
  chunkIndex: number;
  /** 1-based page number when upstream loader was paginated (PDF). */
  pageNumber?: number;
  /** The page where the fragment ends, when it is another one. */
  lastPage?: number;
  /** Where the fragment is in the text of `documentVersion`, as offsets of a JavaScript string. */
  spanStart?: number;
  spanEnd?: number;
  documentVersion?: number;
  /** Stack of heading titles active when the fragment was emitted (MD, HTML). */
  headingPath?: string[];
  /** True when the chunk exceeds `chunkSize` because the separator hierarchy
   * was exhausted (no `\n\n`, `\n`, ` `, or empty separator could split further).
   * Excluded from the `chunks_within_token_budget` denominator per EC-6. */
  oversize_atomic?: boolean;
  /** ROADMAP-v2 M0 — per-chunk modality propagated from `LoadedChunkMeta.contentType`
   * (`text|image|audio|video|table`). Persisted in `chunks.content_type`. Absent ⇒ `text`. */
  contentType?: string;
  /** ROADMAP-v2 M2 (#81) — per-chunk media track propagated from `LoadedChunkMeta.mediaTrack`
   * (`audio|visual`, video only). The track-aware chunker never merges across tracks, so a
   * stored chunk carries exactly one track. Persisted in `chunks.media_track`. Absent ⇒ null
   * (non-video chunks). */
  mediaTrack?: 'audio' | 'visual';
  /** ROADMAP-v2 M3 — structured row/col grid propagated from `LoadedChunkMeta.table`
   * for a `table` fragment (present only when a table segment yields a single fragment;
   * an oversize split table keeps this on the first fragment only). */
  table?: { rows: string[][]; columns?: string[] };
}

/** Intermediate chunker output. R1.5 pipeline orchestrator promotes this to
 * the R0.1 `Chunk` schema by adding `id`/`document_id`/`collection`/`created_at`.
 * Chunkers CANNOT supply those fields without knowledge of pipeline state. */
export interface ChunkedFragment {
  text: string;
  tokenCount: number;
  meta: ChunkedFragmentMeta;
}

/** Caller-controlled options shared by every chunker invocation. */
export interface ChunkOptions {
  /** Override the propagated `sourceUri` (rare; primarily for inline testing). */
  sourceUri?: string;
}

/** Streaming chunker contract — consume `AsyncIterable<TIn>` (default
 * `LoadedChunk` from R1.1 loaders), emit `AsyncIterable<ChunkedFragment>`.
 *
 * Token budget is enforced via the `Tokenizer` injected at factory time
 * (DIP per ADR D3). */
export interface Chunker<TIn = LoadedChunk> {
  chunk(
    input: AsyncIterable<TIn>,
    opts?: ChunkOptions,
  ): AsyncIterable<ChunkedFragment>;
}

/** Domain error raised by chunkers for fail-fast scenarios (Unbreakable Rule 8).
 *
 * Mirrors `LoaderError` shape — message + cause + structured context — so
 * downstream observers can reconstruct what happened without re-running the
 * chunker. */
export class ChunkerError extends Error {
  override readonly name = 'ChunkerError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
