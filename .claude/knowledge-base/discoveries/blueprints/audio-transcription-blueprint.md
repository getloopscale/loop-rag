# Blueprint — Audio transcription (TranscriptionProvider port + audio loader) — ROADMAP-v2 M1

**Slug:** `audio-transcription`
**Date:** 2026-07-05
**Milestone:** ROADMAP-v2 M1
**Verdict target:** SHIPPABLE_WITH_CAVEATS — internal-heavy (M7 provider pattern + M0 modality wiring both in-repo); external prior art = the OpenAI transcription API (installed) + two cloned peers (llama-index Whisper reader, r2r AudioParser).

## Research question

How should looprag ingest audio files — transcribing spoken content to text that flows through
the existing chunk→embed→store pipeline tagged `content_type='audio'` — reusing the M7 provider
pattern, the M0 modality wiring, and the Loader port, with a stubbable `TranscriptionProvider`
and zero new runtime dependencies?

## Baseline (verified file:line)

| Seam | Anchor | State |
|---|---|---|
| Loader model (Buffer→text, injectable seam, MIME-keyed) | `packages/core/src/domain/loaders/ocr-loader.ts:34-64` | `createOcrLoader()` zero-arg; injectable `recognize`; emits `meta.contentType` |
| MIME→loader registry | `packages/api/src/server/ingest/file-to-text.ts:33-45` | zero-arg factories; add audio MIMEs → `createAudioLoader` |
| Modality-by-MIME (M0) | `packages/api/src/server/ingest/file-to-text.ts:65-72` (`MODALITY_BY_MIME`) | add audio MIMEs → `'audio'` (no new plumbing — M0 threads it) |
| Provider port model | `packages/core/src/domain/embedders/types.ts:34-56,92-102` | `Embedder` (provider tag, model, methods, `EmbedderError`, `dispose`, `signal`) |
| Concrete OpenAI impl model | `packages/core/src/domain/embedders/openai-embedder.ts:155-238` | factory, eager key validation, injectable client, `executeWithBackoff` |
| Provider selection (M7) | `packages/api/src/server/providers/embedder-selection.ts:43-56` | env `LOOPKNOWLEDGE_*_PROVIDER` + key → concrete, else stub |
| Upload runs the loader | `packages/api/src/server/handlers/documents.ts:183,602,613` | `fileToText` dispatches `MIME_TO_LOADER`, flattens to text, stores `raw_content` + `content_type` |
| Typed-error surface | `file-to-text.ts:87-93` + `documents.ts:184-186` | loader throw → `FileParseError` → `422 file_parse_error` |
| openai dep + audio API | `packages/core/package.json:166` (`openai ^6.41.0`); `node_modules/openai/resources/audio/transcriptions.d.ts` | `client.audio.transcriptions.create({file,model,response_format,…})` |
| audio/video scaffold | `packages/core/src/contract/document/mode.ts:11-21` | `VideoModeSchema`, `audio?: boolean` — inert param scaffold |

## OpenAI transcription API (installed `openai@^6.41.0`)

`client.audio.transcriptions.create({ file: Uploadable, model, response_format?, language?, prompt?, timestamp_granularities? })`.
- **Models** (`audio.d.ts:13`): `whisper-1 | gpt-4o-transcribe | gpt-4o-mini-transcribe | …`. **`verbose_json` + segment/word timestamps are `whisper-1`-only** — gpt-4o-transcribe returns bare `{text}` json (`transcriptions.d.ts:570-576`).
- **Return** (`transcriptions.d.ts:27-32`): `json`→`{text}`; `verbose_json`→`{text, duration, language, segments:[{start,end,text,…}], words?}`; `text/srt/vtt`→`string`.
- **File from Buffer:** `Uploadable` excludes Buffer (`internal/uploads.d.ts:23`) → use `await OpenAI.toFile(buffer, 'audio.<ext>', { type: mime })` (`internal/to-file.d.ts:33-43`).

## ADRs

### D1 — `TranscriptionProvider` port mirrors the `Embedder` port (DIP, stubbable)
`transcribe(audio: Buffer, opts?: { signal?; language? }): Promise<{ text: string; segments?: TranscriptSegment[] }>`;
`readonly provider: 'stub' | 'openai'`; `readonly model: string`; typed `TranscriptionError` (mirrors `EmbedderError`). Stub returns deterministic `{text}`; OpenAI impl calls the installed SDK.
**Alternatives:** a universal-proxy transcription abstraction — rejected (embedder ADR D2 precedent: native impls per provider). Reusing `LlmProvider` — rejected (transcription is a distinct capability, not chat).

### D2 — default `whisper-1` + `response_format='verbose_json'`; model configurable
Whisper-1 gives segment timestamps (the DoD's "segment timestamps when the provider returns them"). Model overridable via `LOOPKNOWLEDGE_TRANSCRIPTION_MODEL`; a gpt-4o-transcribe model → `json` (no segments). Peers (llama-index, r2r) chose plain `text`; we choose `verbose_json` to honor the DoD's optional-segments clause while the transcript text drives chunking.
**Alternatives:** `gpt-4o-mini-transcribe` default (cheaper, no timestamps) — offered as an env override, not the default.

### D3 — the audio loader runs at UPLOAD (handler `fileToText`), not the worker
`MIME_TO_LOADER` factories are zero-arg and run inside `fileToText` at upload; the worker is TXT-only. So `createAudioLoader()` is zero-arg with a default `transcribe` seam that calls `selectTranscriptionProvider()` internally (mirrors OCR/tesseract lazy-import), injectable for tests. Modality `'audio'` is threaded by M0's `mimeToContentType` — the loader also tags `meta.contentType='audio'` for the direct-pipeline path.
**Alternatives:** move transcription into the async worker (survives large files / retries via #74 `failed`) — deferred (a Drawback + followup); it needs new worker-loader wiring that M0's architecture does not have. M1 stays on the M0 upload path for consistency.

### D4 — transcription failure THROWS a typed error (diverges from OCR best-effort)
The audio loader throws `TranscriptionError` on failure (and on empty/silent transcript, for auditability) → `fileToText` wraps → `422 file_parse_error`. NOT the OCR swallow-and-skip. Fail-fast (Rule 8).
**Alternatives:** best-effort skip like OCR — rejected (a silently-dropped audio doc is worse than a clear 422; the plan wants fail-fast).

### D5 — reuse the OpenAI SDK's native retry, not the embedder's `executeWithBackoff`
The transcription provider configures `new OpenAI({ maxRetries })` (SDK built-in exponential retry) + passes `signal`, avoiding a cross-feature import of `embedders/_internal/execute-with-backoff.ts` (architecture.md §2 — no cross-adapter wiring). Rule 9: the SDK already retries.
**Alternatives:** import `executeWithBackoff` cross-feature (coupling) or lift it to a shared `_internal` (touches embedders, out of M1 scope) — both rejected for M1.

### D6 — File conversion via `OpenAI.toFile(buffer, name, {type})`
The loader holds a Buffer; `Uploadable` excludes Buffer. Use the SDK's `toFile` helper with an extension derived from the MIME.

## Coverage Corner 1 — Integration tests
Real-PG proof (mirrors M0 T3.1 + the worker-pipeline wiring test): ingest a short audio buffer via the direct pipeline with a STUB transcription provider (deterministic transcript) → chunks stored `content_type='audio'` → modality-filtered retrieval returns them. Plus an api handler test: a multipart audio upload (`audio/mpeg`) with a stubbed provider → doc stored, `content_type='audio'` threaded. The real-OpenAI path is gated behind `OPENAI_API_KEY` (like other integration tests).

## Coverage Corner 2 — Dependencies
**Zero new runtime deps.** `openai ^6.41.0` (already declared, `packages/core/package.json:166`) provides `audio.transcriptions` + `toFile`. No ffmpeg/whisper-local. (`/deps-audit` confirms the empty delta.)

## Coverage Corner 3 — Tools
- Transcription: `client.audio.transcriptions.create` (installed SDK).
- Test runner: vitest (unit with stub provider; integration real-PG gated by `LOOPKNOWLEDGE_PG_URI`; real-OpenAI gated by `OPENAI_API_KEY`).
- Lint/type: eslint + tsc.

## Coverage Corner 4 — Techniques
- **Injectable seam:** `createAudioLoader({ transcribe? })` — default builds the OpenAI provider; tests inject a deterministic stub.
- **verbose_json → segments:** map `TranscriptionVerbose.segments` to `{start,end,text}[]`; attach to `LoadedChunkMeta.segments` (new optional field) when present.
- **Modality reuse:** extend `MODALITY_BY_MIME` (M0) with audio MIMEs → `'audio'`; the loader also sets `meta.contentType='audio'`.
- **Fail-fast:** throw `TranscriptionError`; empty transcript is a typed error.

## Prior Art & Related Work
- **llama-index** — `WhisperReader` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-whisper/…/whisper/base.py:15-53,82-113`): factory-with-injectable-client, default `whisper-1`, `response_format='text'`, transcript → one `Document`. Buffer→`BytesIO(name='audio.mp3')` (`:73-76`) = the `toFile` analog.
- **r2r** — `AudioParser` (`.claude/knowledge-base/references/r2r/py/core/parsers/media/audio_parser.py:19-67`): `AsyncParser[bytes]`, transcribe → `yield text`, on error **log + raise** (fail-fast, matches ADR D4); registered MIME-keyed (`.../ingestion/r2r/base.py:66`); `audio_transcription_model` config field (matches D2 env-model).
- **In-repo** — M7 provider pattern (embedders/llm-providers + selection), M0 modality wiring (`mimeToContentType` + `chunks.content_type`), OCR loader (Buffer→text model).

## Open questions (→ resolved in the plan)
- Segment-boundary chunking (chunk per transcript segment) → **defer** (M1 emits the full transcript as one loader chunk; the text chunker splits it; segments are carried in loader meta for a followup). Documented followup.
- 25 MB / request-timeout on long audio at the upload path → **documented Drawback**; async-worker transcription is a followup (D3).
