/**
 * Deterministic stub transcription provider (ROADMAP-v2 M1). Keeps the audio
 * loader + pipeline tests deterministic with no real API call. Mirrors
 * `createStubEmbedder`.
 */

import { TranscriptionError } from './types.js';
import type { TranscriptionProvider, TranscriptionResult } from './types.js';

export interface StubTranscriptionOptions {
  /** The transcript to return for any input. Default: a fixed sentinel. */
  text?: string;
  /** Optional deterministic segments to return alongside the text. */
  segments?: TranscriptionResult['segments'];
}

/** Build a stub provider that returns a fixed transcript. An empty `text`
 * still resolves (the loader — not the provider — enforces the non-empty
 * fail-fast rule per ADR D4, so this stub can exercise that path). */
export function createStubTranscriptionProvider(
  opts: StubTranscriptionOptions = {},
): TranscriptionProvider {
  const text = opts.text ?? 'STUB_TRANSCRIPT the quick brown fox jumps over the lazy dog';
  const segments = opts.segments;
  return {
    provider: 'stub' as const,
    model: 'stub',
    transcribe(audio: Buffer): Promise<TranscriptionResult> {
      // Validate the input at the boundary (Rule 8) — a stub is still a real
      // provider contract: reject a non-Buffer / empty buffer loudly.
      if (!Buffer.isBuffer(audio) || audio.length === 0) {
        return Promise.reject(
          new TranscriptionError('stub transcription: empty or non-buffer audio input', null, {
            length: Buffer.isBuffer(audio) ? audio.length : 'not-a-buffer',
          }),
        );
      }
      return Promise.resolve(segments !== undefined ? { text, segments } : { text });
    },
  };
}
