/**
 * Video loader (ROADMAP-v2 M2) — indexes a short video clip per the caller's
 * `VideoMode`, yielding `LoadedChunk`s tagged `meta.contentType='video'` with a
 * `meta.mediaTrack` of `audio` (transcript) or `visual` (frame OCR).
 *
 *  - AUDIO track (`audio_only` / `audio_video`): the video buffer is transcribed
 *    directly by the M1 `TranscriptionProvider` — OpenAI Whisper accepts mp4/webm
 *    and extracts the audio server-side, so NO ffmpeg is needed for audio (ADR D2).
 *  - VISUAL track (`video_only` / `audio_video`): the `FrameSampler` (system
 *    ffmpeg) extracts key-frames; each frame is OCR'd via the M0 recognize seam
 *    (ADR D4 — OCR-only, no vision-captioning) into a text chunk.
 *
 * Fail-fast (ADR D6): if the selected mode yields NO text from any track (or the
 * sampler throws), the loader throws a typed error → `fileToText` wraps it into a
 * `422 file_parse_error`, never a 500.
 */

import type { VideoMode } from 'looprag-contract/document';

import { createFfmpegFrameSampler } from '../frame-sampling/index.js';
import { createOpenAITranscriptionProvider, TranscriptionError } from '../transcription/index.js';
import type { TranscriptSegment } from '../transcription/index.js';

import { createOcrLoader } from './ocr-loader.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

export interface VideoLoaderOptions {
  /** Which tracks to index. Default `audio_video`. */
  mode?: VideoMode;
  /** Buffer → transcript. Default self-builds the M1 OpenAI Whisper provider. */
  transcribe?: (input: Buffer) => Promise<{ text: string; segments?: TranscriptSegment[] }>;
  /** Video buffer → frame image buffers. Default self-builds the ffmpeg sampler. */
  sample?: (input: Buffer) => Promise<Buffer[]>;
  /** Frame image buffer → OCR text. Default self-builds the M0 tesseract OCR. */
  recognize?: (frame: Buffer) => Promise<string>;
  /** Max frames for the visual track (bounded). Default 8. */
  maxFrames?: number;
  /** Filename/mime hints for the audio track's provider (ADR D6). */
  filename?: string;
  mimeType?: string;
}

/** Default recognize: run the M0 OCR loader over a single frame and join its text. */
async function ocrFrame(frame: Buffer): Promise<string> {
  const ocr = createOcrLoader();
  let text = '';
  for await (const chunk of ocr.load(frame)) text += chunk.text;
  return text;
}

export function createVideoLoader(opts: VideoLoaderOptions = {}): Loader<Buffer> {
  const mode: VideoMode = opts.mode ?? 'audio_video';
  const transcribe =
    opts.transcribe ??
    ((input: Buffer) =>
      createOpenAITranscriptionProvider({
        ...(opts.filename !== undefined ? { filename: opts.filename } : {}),
        ...(opts.mimeType !== undefined ? { mimeType: opts.mimeType } : {}),
      }).transcribe(input));
  const sample = opts.sample ?? ((input: Buffer) => createFfmpegFrameSampler().sample(input, { maxFrames: opts.maxFrames ?? 8 }));
  const recognize = opts.recognize ?? ocrFrame;

  const wantAudio = mode === 'audio_only' || mode === 'audio_video';
  const wantVisual = mode === 'video_only' || mode === 'audio_video';

  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const sourceUri = loadOpts?.sourceUri ?? 'memory://buffer';
      let emitted = 0;
      let chunkIndex = 0;
      // Before the transcript, which is a paid call: without ffmpeg the video fails, and the transcript
      // was paid for and lost (#462). A failure here is fatal for a mode that needs the frames (ADR D6).
      const frames = wantVisual ? await sample(input) : [];

      if (wantAudio) {
        const result = await transcribe(input);
        const text = result.text.trim();
        if (text.length > 0) {
          emitted++;
          yield {
            text: result.text,
            meta: {
              sourceUri,
              chunkIndex: chunkIndex++,
              contentType: 'video',
              mediaTrack: 'audio',
              ...(result.segments !== undefined && result.segments.length > 0
                ? { segments: result.segments }
                : {}),
            },
          };
        }
      }

      if (wantVisual) {
        // OCR of an individual frame is best-effort (a blank frame yields no chunk).
        for (const frame of frames) {
          const frameText = (await recognize(frame)).trim();
          if (frameText.length === 0) continue;
          emitted++;
          yield {
            text: frameText,
            meta: { sourceUri, chunkIndex: chunkIndex++, contentType: 'video', mediaTrack: 'visual' },
          };
        }
      }

      if (emitted === 0) {
        // ADR D6 — the selected mode produced no text from any track: fail-fast typed
        // error (a silently-empty video doc is worse than a clear 422).
        const detail =
          wantVisual && !wantAudio
            ? 'no OCR text from any sampled frame'
            : wantAudio && !wantVisual
              ? 'empty transcript'
              : 'no transcript and no OCR text';
        throw new TranscriptionError(
          `video indexing produced no text (${mode}, ${sourceUri}): ${detail}`,
          null,
          { mode },
        );
      }
    },
  };
}
