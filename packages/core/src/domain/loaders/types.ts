/**
 * Public loader contract for `looprag-core/loaders`.
 *
 * Per plan r1-1-loaders v1.1 ADRs D1 (single interface, not an ABC) and D2
 * (output `AsyncIterable<LoadedChunk>`).
 */

/** Per-chunk provenance carried alongside the extracted text. */
export interface LoadedChunkMeta {
  /** URI of the source (e.g., "file:///tmp/doc.pdf", "memory://buffer"). */
  sourceUri: string;
  /** Monotonic 0-based index of the chunk within a single load invocation. */
  chunkIndex: number;
  /** 1-based page number when the source has a paginated structure (PDF). */
  pageNumber?: number;
  /** Stack of heading titles active when the chunk was emitted (MD, HTML). */
  headingPath?: string[];
  /**
   * ROADMAP-v2 M0 — per-chunk modality (`text|image|audio|video|table`). A loader
   * sets this when its output is a non-text modality (e.g. the OCR loader emits
   * `image`). Propagated through the chunker to `ChunkedFragmentMeta.contentType`
   * and persisted in the `chunks.content_type` column. Absent ⇒ `text`.
   */
  contentType?: string;
  /**
   * ROADMAP-v2 M1 — transcript segment timestamps (`{start,end,text}[]`) when an
   * audio loader's provider returns them (whisper-1 verbose_json). Carried on the
   * loader's emitted chunk; segment-boundary chunking is a documented followup.
   */
  segments?: { start: number; end: number; text: string }[];
  /**
   * ROADMAP-v2 M2 — for a `video` document, whether this chunk came from the
   * transcribed audio track (`audio`) or an OCR'd visual frame (`visual`).
   * Absent for non-video modalities. Carried on the loader's emitted chunk.
   */
  mediaTrack?: 'audio' | 'visual';
  /**
   * ROADMAP-v2 M3 — for a `table` chunk, the structured row/col grid preserved
   * alongside the markdown rendered into `text` (raw, unescaped cells). `columns`
   * is the header row when the source distinguishes one. Absent for non-table
   * chunks. Propagated through the chunker to `ChunkedFragmentMeta.table`.
   */
  table?: { rows: string[][]; columns?: string[] };
}

/** A single piece of extracted text plus its provenance. */
export interface LoadedChunk {
  text: string;
  meta: LoadedChunkMeta;
}

/** Caller-controlled options shared by every loader. */
export interface LoadOptions {
  sourceUri?: string;
}

/**
 * Streaming loader contract — one input value, an async stream of chunks.
 *
 * `TIn` defaults to `Buffer` because PDF + the other binary-friendly loaders
 * operate on byte buffers; text-shaped loaders (MD, HTML) accept `Buffer | string`.
 */
export interface Loader<TIn = Buffer> {
  load(input: TIn, opts?: LoadOptions): AsyncIterable<LoadedChunk>;
}

/**
 * Domain error raised by loaders for fail-fast scenarios (Unbreakable Rule 8).
 *
 * Always preserves the underlying `cause` and a structured `context` so that
 * downstream observers can reconstruct what happened without re-running the loader.
 */
export class LoaderError extends Error {
  override readonly name = 'LoaderError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
