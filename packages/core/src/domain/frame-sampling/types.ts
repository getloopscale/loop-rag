/**
 * Public frame-sampling contract for `looprag-core/frame-sampling` (ROADMAP-v2 M2).
 *
 * Mirrors the `TranscriptionProvider` port (ADR D3): a single `FrameSampler`
 * interface + factory functions (fake + system-ffmpeg), a typed
 * `FrameExtractionError` (Inquebrável Rule 8). A sampler converts video bytes
 * into an array of frame image buffers (PNG); the video loader OCRs each frame
 * (reusing the M0 recognize seam) into the visual track.
 */

/** Caller-controlled options. `maxFrames` bounds the extraction budget (heavy,
 * synchronous at the upload boundary). `signal` cancels a long extraction. */
export interface FrameSampleOptions {
  /** Maximum number of frames to extract (bounded resource use). Default 8. */
  maxFrames?: number;
  /** Optional cancellation signal (aborts the ffmpeg subprocess). */
  signal?: AbortSignal;
}

/** Video-bytes-to-frame-images sampler port. Implementations: `createStubFrameSampler`
 * (deterministic, tests) and `createFfmpegFrameSampler` (system ffmpeg subprocess). */
export interface FrameSampler {
  /** Sampler tag. */
  readonly sampler: 'stub' | 'ffmpeg';
  /** Extract up to `maxFrames` evenly-spaced frame image buffers from a video. */
  sample(video: Buffer, opts?: FrameSampleOptions): Promise<Buffer[]>;
}

/**
 * Domain error for fail-fast frame-extraction failures (Rule 8). Mirrors
 * `TranscriptionError` — message + cause + structured context — thrown on:
 * ffmpeg absent from PATH, a non-zero exit / decode failure, a timeout, or an
 * empty/non-buffer input (ADR D6 — a video upload that cannot be sampled is a
 * typed 422, never a silent skip or a 500).
 */
export class FrameExtractionError extends Error {
  override readonly name = 'FrameExtractionError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
