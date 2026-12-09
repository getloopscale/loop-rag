/**
 * `looprag-core/transcription` barrel (ROADMAP-v2 M1) — the TranscriptionProvider
 * port + its stub and OpenAI Whisper implementations.
 */

export type {
  TranscriptionProvider,
  TranscriptionResult,
  TranscriptionOptions,
  TranscriptSegment,
} from './types.js';
export { TranscriptionError } from './types.js';
export { createStubTranscriptionProvider } from './stub-transcription-provider.js';
export type { StubTranscriptionOptions } from './stub-transcription-provider.js';
export {
  createOpenAITranscriptionProvider,
  type OpenAITranscriptionOptions,
} from './openai-transcription-provider.js';

// ADR 0007 — a caller of this subpath must be able to `instanceof` the typed
// failure this subpath can throw, without reaching into `_internal/`.
export { OptionalDependencyMissingError } from '../_internal/load-optional-module.js';
