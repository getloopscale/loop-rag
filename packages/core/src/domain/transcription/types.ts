/**
 * Public transcription contract for `looprag-core/transcription` (ROADMAP-v2 M1).
 *
 * Mirrors the `Embedder` port shape (ADR D1): a single `TranscriptionProvider`
 * interface + factory functions per provider (stub + OpenAI Whisper), a typed
 * `TranscriptionError` (Unbreakable Rule 8), and `provider`/`model` identity.
 * A provider converts audio bytes → `{ text, segments? }`. The audio loader
 * (`createAudioLoader`) consumes this port; the transcript flows through the
 * unchanged chunk→embed→store pipeline tagged `content_type='audio'`.
 */

/** A whisper-1 `verbose_json` time span. Absent for the other models (`json`). */
export interface TranscriptSegment {
  /** Segment start, seconds from the audio origin. */
  start: number;
  /** Segment end, seconds from the audio origin. */
  end: number;
  /** Transcribed text of this segment. */
  text: string;
}

/** Result of a transcription. `segments` is present only when the provider +
 * response_format return timestamps (whisper-1 verbose_json). */
export interface TranscriptionResult {
  text: string;
  segments?: TranscriptSegment[];
}

/** Caller-controlled options. `signal` cancels mid-flight (AbortError is NOT
 * retried by the SDK). `language` is an ISO-639-1 hint that improves accuracy. */
export interface TranscriptionOptions {
  signal?: AbortSignal;
  language?: string;
}

/** Audio-bytes-to-text transcription port. Implementations: `createStubTranscriptionProvider`
 * (deterministic, tests) and `createOpenAITranscriptionProvider` (Whisper via the openai SDK). */
export interface TranscriptionProvider {
  /** Provider tag. Extends as new providers land. */
  readonly provider: 'stub' | 'openai';
  /** Provider-specific model id (e.g. `gpt-transcribe`); `'stub'` for the stub. */
  readonly model: string;
  /** Transcribe audio bytes to text (+ optional timestamped segments). */
  transcribe(audio: Buffer, opts?: TranscriptionOptions): Promise<TranscriptionResult>;
  /** Optional cleanup (idempotent). */
  dispose?(): void;
}

/**
 * Domain error for fail-fast transcription failures (Rule 8). Mirrors
 * `EmbedderError` — message + cause + structured context — so an observer can
 * reconstruct what happened without re-running. Thrown on: missing credential
 * at construct, API failure after SDK retries, and empty/silent transcript
 * (ADR D4 — a dropped audio doc is worse than a clear typed error).
 */
export class TranscriptionError extends Error {
  override readonly name = 'TranscriptionError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
