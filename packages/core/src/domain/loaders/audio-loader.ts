/**
 * Audio loader (ROADMAP-v2 M1) — transcribes an audio file to text via a
 * `TranscriptionProvider`, then yields the transcript as a `LoadedChunk` tagged
 * `meta.contentType='audio'` (+ `meta.segments` when the provider returns them).
 *
 * Models the OCR loader (`ocr-loader.ts`): a zero-arg factory with an injectable
 * `transcribe` seam so tests stay deterministic; the default seam self-builds the
 * OpenAI Whisper provider from env (mirrors OCR's tesseract lazy-import), so the
 * upload-time `MIME_TO_LOADER` registry can construct it with no arguments.
 *
 * DIVERGES from OCR (ADR D4): transcription failure — and an empty/silent
 * transcript — THROW a typed `TranscriptionError` (never swallowed). At the upload
 * boundary `fileToText` wraps it into a `422 file_parse_error` (fail-fast, Rule 8),
 * never a 500. A dropped audio doc is worse than a clear typed error.
 */

import { createOpenAITranscriptionProvider, TranscriptionError } from '../transcription/index.js';
import type { TranscriptSegment } from '../transcription/index.js';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';

export interface AudioLoaderOptions {
  /** Buffer → transcript (+ optional segments). Injected in tests. Default
   * self-builds the OpenAI Whisper provider from env (OPENAI_API_KEY /
   * LOOPKNOWLEDGE_TRANSCRIPTION_MODEL) and calls it. */
  transcribe?: (
    input: Buffer,
  ) => Promise<{ text: string; segments?: TranscriptSegment[] }>;
  /** Filename hint (with the real extension) for the default provider's `toFile`
   * so a wav/m4a/flac upload is not sent to Whisper as mp3 (ADR D6). */
  filename?: string;
  /** MIME type hint passed to the default provider's `toFile({ type })` (ADR D6). */
  mimeType?: string;
}

export function createAudioLoader(opts: AudioLoaderOptions = {}): Loader<Buffer> {
  const transcribe =
    opts.transcribe ??
    ((input: Buffer) =>
      createOpenAITranscriptionProvider({
        ...(opts.filename !== undefined ? { filename: opts.filename } : {}),
        ...(opts.mimeType !== undefined ? { mimeType: opts.mimeType } : {}),
      }).transcribe(input));

  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const result = await transcribe(input);
      const text = result.text.trim();
      if (text.length === 0) {
        // ADR D4 — fail-fast: a silent/empty transcript is a typed error, not a
        // swallowed no-op (the OCR loader skips; audio must not).
        throw new TranscriptionError(
          `audio transcription produced an empty transcript (${loadOpts?.sourceUri ?? 'memory://buffer'})`,
          null,
          {},
        );
      }
      yield {
        text: result.text,
        meta: {
          sourceUri: loadOpts?.sourceUri ?? 'memory://buffer',
          chunkIndex: 0,
          contentType: 'audio',
          ...(result.segments !== undefined && result.segments.length > 0
            ? { segments: result.segments }
            : {}),
        },
      };
    },
  };
}
