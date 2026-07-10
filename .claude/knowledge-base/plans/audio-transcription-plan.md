---
slug: audio-transcription
milestone_id: M1
roadmap: ROADMAP-v2.md
created_at: 2026-07-05
goal: Ingest audio files by transcribing them to text (OpenAI Whisper via a stubbable TranscriptionProvider port) that flows through the existing pipeline tagged content_type='audio', proven against real Postgres.
---

# Plan — Audio transcription (TranscriptionProvider port + audio loader) — ROADMAP-v2 M1

## Context

ROADMAP-v2 M1, built on M0 (the `content_type` foundation, delivered). The Ragie teardown named
multimodal the #1 gap; audio transcription is its highest-ROI slice. This milestone adds a
`TranscriptionProvider` port (DIP, stubbable) + an audio loader that transcribes an uploaded audio
file to text, flowing through the unchanged chunk→embed→store pipeline tagged `content_type='audio'`.
Grounded in the discovery blueprint
`.claude/knowledge-base/discoveries/blueprints/audio-transcription-blueprint.md` (ADR D1 port
mirrors Embedder; D2 whisper-1 verbose_json; D3 loader-runs-at-upload; D4 fail-fast typed error;
D5 SDK native retry; D6 toFile). **Zero new runtime dependencies** — `openai ^6.41.0` (already
declared) ships `audio.transcriptions` + `toFile`.

Complies with `.claude/rules/architecture.md` (DIP — the port is a domain interface, the OpenAI
impl an adapter; no cross-feature wiring), `.claude/rules/testing.md` (stub-provider unit + real-PG
integration), `.claude/rules/error-handling.md` (typed `TranscriptionError`, fail-fast — never a
500), and Rule 9/KISS (reuse the installed openai SDK + M0 modality wiring + M7 provider pattern).

## Goal

Add a `TranscriptionProvider` port (stub + OpenAI Whisper impl) and an audio loader registered for
audio MIMEs, such that an uploaded audio file is transcribed and its chunks are stored + retrieved
`content_type='audio'` — verified by a green `pnpm -r test` including a new real-PG integration test.

**Metric:** the new real-PG integration test passes — ingest an audio buffer via the pipeline with
a stub transcription provider → `SELECT content_type FROM chunks` = `'audio'` → retrieval with
`filter={content_type:{$eq:'audio'}}` returns the transcript chunks.

## Baseline Context

### Files that will be touched

| File | LoC | Role |
|---|---|---|
| `packages/core/src/domain/transcription/types.ts` | NEW | `TranscriptionProvider` port + `TranscriptionError` + `TranscriptSegment` |
| `packages/core/src/domain/transcription/stub-transcription-provider.ts` | NEW | deterministic stub |
| `packages/core/src/domain/transcription/openai-transcription-provider.ts` | NEW | Whisper impl (whisper-1 verbose_json, toFile, SDK retry) |
| `packages/core/src/domain/transcription/index.ts` | NEW | barrel |
| `packages/core/src/domain/loaders/audio-loader.ts` | NEW | Buffer→transcript loader (injectable `transcribe` seam) |
| `packages/core/src/domain/loaders/types.ts` | ~70 | `LoadedChunkMeta` gains optional `segments?` (M1) |
| `packages/core/src/domain/loaders/index.ts` | ~10 | export `createAudioLoader` |
| `packages/api/src/server/ingest/file-to-text.ts` | ~95 | register audio MIMEs in `MIME_TO_LOADER` (`:33-45`) + `MODALITY_BY_MIME` audio→`'audio'` (`:65-72`) |
| `packages/core/package.json` exports | — | expose `looprag/transcription` if needed by api |

### Current callers / dependents

- `MIME_TO_LOADER` is consumed by `fileToText` (`file-to-text.ts:74-93`), called at upload by
  `parseMultipartUpload` (`documents.ts:183`) + the connectors + `documents-content.ts`.
- `mimeToContentType` (M0) is called at `documents.ts:207` + reset in `reingestMetadata` sites.
- `LoadedChunkMeta` is produced by every loader, consumed by the chunkers → `chunks` insert.
- The OpenAI SDK client pattern is used by `createOpenAIEmbedder` (`openai-embedder.ts:182`).

### Domain glossary

- *TranscriptionProvider* — a DIP port converting audio bytes → `{ text, segments? }`.
- *segment* — a whisper-1 verbose_json time span `{ start, end, text }`.
- *audio loader* — a `Loader<Buffer>` that transcribes then yields the transcript as `LoadedChunk`(s).
- *toFile* — the openai SDK helper converting a Buffer to an `Uploadable`.

### Architecture boundaries affected

The port is a new domain interface (`packages/core/src/domain/transcription/`); the OpenAI impl is
its adapter. The audio loader is a domain `Loader`. Registration happens at the api ingest boundary
(`MIME_TO_LOADER`). No inner→outer import; the loader self-builds its provider from env (mirrors the
OCR loader's tesseract default). Complies with `architecture.md` §2 (adapters implement domain
interfaces; no cross-feature wiring — D5 avoids importing embedders/_internal).

## Prior Art & Related Work

- **llama-index** `WhisperReader` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-whisper/…/whisper/base.py:15-113`) — factory-with-injectable-client, `whisper-1`, transcript→Document; Buffer→`BytesIO(name=…)`.
- **r2r** `AudioParser` (`.claude/knowledge-base/references/r2r/py/core/parsers/media/audio_parser.py:19-67`) — `bytes`→transcribe→`yield text`, log+raise on error (fail-fast), MIME-keyed registry, `audio_transcription_model` config.
- **In-repo** — M7 provider pattern (`embedders/openai-embedder.ts`, `embedder-selection.ts`); M0 modality wiring (`mimeToContentType`, `chunks.content_type`); OCR loader (`ocr-loader.ts`).

## ADRs

### D1 — `TranscriptionProvider` port mirrors `Embedder` (DIP, stubbable)
`transcribe(audio: Buffer, opts?: { signal?; language? }): Promise<{ text: string; segments?: TranscriptSegment[] }>`; `provider: 'stub'|'openai'`; `model: string`; typed `TranscriptionError`.
**Alternatives:** universal-proxy transcription abstraction — rejected (embedder ADR D2: native impls per provider); reuse `LlmProvider` — rejected (distinct capability). **Cites:** `architecture.md` §2, `embedders/types.ts`.

### D2 — default `whisper-1` + `verbose_json`; model via `LOOPKNOWLEDGE_TRANSCRIPTION_MODEL`
Whisper-1 returns segment timestamps (the DoD's optional-segments clause). A gpt-4o-transcribe model → `json` (no segments). **Alternatives:** gpt-4o-mini default (cheaper, no timestamps) — offered as env override. Peers chose plain `text`; we choose verbose_json to honor the segments clause.

### D3 — audio loader runs at UPLOAD (handler), not the worker
`MIME_TO_LOADER` factories are zero-arg and run in `fileToText`; the worker is TXT-only. `createAudioLoader()` is zero-arg with a default `transcribe` seam that self-builds the OpenAI provider from env (mirrors OCR/tesseract), injectable for tests. Modality `'audio'` via M0 `mimeToContentType`. **Alternatives:** async-worker transcription (survives large files / #74 retry) — deferred (Drawback + followup; needs new worker wiring absent in M0's architecture).

### D4 — transcription failure THROWS a typed error (diverges from OCR best-effort)
The audio loader throws `TranscriptionError` on failure AND on empty/silent transcript → `fileToText` → `422 file_parse_error`. Fail-fast (Rule 8). **Alternatives:** best-effort skip like OCR — rejected (a silently-dropped audio doc is worse than a clear 422).

### D5 — reuse the OpenAI SDK's native retry, not `executeWithBackoff`
`new OpenAI({ maxRetries })` + pass `signal`; avoids a cross-feature import of `embedders/_internal/execute-with-backoff.ts` (`architecture.md` §2). Rule 9: the SDK retries. **Alternatives:** import cross-feature (coupling) / lift to shared _internal (touches embedders, out of scope) — rejected for M1.

### D6 — File conversion via `OpenAI.toFile(buffer, name, {type})`
The loader holds a Buffer; the SDK's `Uploadable` type excludes Buffer, so the OpenAI impl converts via `await OpenAI.toFile(buffer, 'audio.<ext>', { type: mime })` (extension derived from the MIME). **Alternatives:** construct a `File` manually — rejected (toFile is the SDK's documented helper, Rule 9).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Transcription runs synchronously in the upload request (25 MB / gateway timeout on long audio) | MEDIUM | Bounded by the existing `MAX_RAW_CONTENT_BYTES` cap; documented; async-worker transcription is a followup (D3) | impl |
| Real OpenAI cost + nondeterminism in tests | MEDIUM | Unit + integration use a STUB provider (deterministic); the real-OpenAI path is gated behind `OPENAI_API_KEY` like other integration tests | impl |
| A transcription API failure could surface as a 500 | HIGH | The loader throws a typed `TranscriptionError` → `fileToText` wraps → `422 file_parse_error`; negative test asserts the 422 (never 500) | impl |
| `Uploadable` excludes Buffer → a naive `create({file: buffer})` is a type error | LOW | Use `OpenAI.toFile(buffer, name, {type})` (D6); unit test the OpenAI impl with an injected mock client | impl |

## Unresolved Questions

- Segment-boundary chunking (one chunk per transcript segment) → **resolved: defer** — M1 emits the
  full transcript as one loader chunk (the text chunker splits it); segments are carried in loader
  meta for a followup. (none open at implement time.)

## Failure scenarios (external I/O — OpenAI transcription API)

- API 4xx/5xx / network error → the OpenAI impl surfaces a `TranscriptionError` (after SDK retries);
  the loader rethrows → `422 file_parse_error` at upload. Test: injected mock client rejects → the
  provider throws `TranscriptionError`; the loader throws; `fileToText` maps to 422.
- Empty/silent transcript → `TranscriptionError` (D4). Test: stub returns `''` → loader throws.
- Abort mid-flight → `signal` propagates to the SDK; `AbortError` is not retried.

## Dependency Graph

```
Phase 1 (port + impls) ──▶ Phase 2 (audio loader + MIME/modality wiring) ──▶ Phase 3 (real-PG proof + SDK/OpenAPI)
   T1.1 port+stub ──▶ T1.2 openai impl        T2.1 loader ──▶ T2.2 registry+modality
```

## Phase 1 — TranscriptionProvider port + implementations

### T1.1 — `TranscriptionProvider` port + `TranscriptionError` + stub
- **Why this step:** the DIP seam everything else depends on; the stub makes all downstream tests deterministic (no real API).
- **Files to edit:** `packages/core/src/domain/transcription/types.ts` (NEW — port, `TranscriptSegment`, `TranscriptionError`), `stub-transcription-provider.ts` (NEW), `index.ts` (NEW), `packages/core/package.json` (add the `looprag/transcription` export if api needs it).
- **Deep dependency analysis:** mirrors `embedders/types.ts` (`EmbedderError` shape) + `createStubEmbedder`. No consumers yet (T2.1 is the first).
- **TDD:** unit — `createStubTranscriptionProvider({ text: 'hello' }).transcribe(buf)` resolves `{ text: 'hello' }`; `provider==='stub'`.
- **Acceptance criteria:** port compiles; stub deterministic; `TranscriptionError` is a typed Error with context.
- **DoD:** unit green; typecheck clean.
#### Concurrency tests
(none — single-threaded) — a pure provider interface + deterministic stub; no shared state.

### T1.2 — OpenAI Whisper transcription provider
- **Why this step:** the real capability — transcribe audio bytes via the installed SDK.
- **Files to edit:** `packages/core/src/domain/transcription/openai-transcription-provider.ts` (NEW), `index.ts`.
- **Deep dependency analysis:** mirrors `createOpenAIEmbedder` (`openai-embedder.ts:155-238`) — eager key validation, injectable `client`, `new OpenAI({ maxRetries })`. Calls `client.audio.transcriptions.create({ file: await OpenAI.toFile(buf, 'audio.<ext>', {type}), model, response_format: 'verbose_json', language?, signal })`; maps `{text, segments}`.
- **TDD:** unit with an INJECTED mock client — asserts (a) `transcriptions.create` called with the resolved model + verbose_json; (b) returns `{text, segments}` mapped from the SDK shape; (c) a rejecting client → throws `TranscriptionError` (never leaks the raw error); (d) missing `OPENAI_API_KEY` + no injected client → `TranscriptionError` at construct.
- **Acceptance criteria:** whisper-1 default; `LOOPKNOWLEDGE_TRANSCRIPTION_MODEL` override; gpt-4o model → json (no segments); typed error on failure.
- **DoD:** unit green; no real API in unit tests.
#### Concurrency tests
(none — single-threaded) — a single API call per invocation; SDK client is stateless per call.

## Phase 2 — Audio loader + MIME/modality wiring

### T2.1 — `createAudioLoader` (Buffer→transcript, fail-fast, contentType='audio')
- **Why this step:** the Loader that plugs transcription into the ingest pipeline.
- **Files to edit:** `packages/core/src/domain/loaders/audio-loader.ts` (NEW), `packages/core/src/domain/loaders/types.ts` (`LoadedChunkMeta` + optional `segments?`), `packages/core/src/domain/loaders/index.ts` (export).
- **Deep dependency analysis:** mirrors `ocr-loader.ts:34-64` — zero-arg factory, injectable `transcribe?` seam (default self-builds the OpenAI provider from env), emits `LoadedChunk` with `meta.contentType='audio'` (+ `meta.segments` when present). DIVERGES from OCR: THROWS `TranscriptionError` on failure / empty transcript (D4), does not swallow.
- **TDD:** unit with a stub `transcribe` — (a) a good transcript → one `LoadedChunk`, `meta.contentType==='audio'`, text = transcript; (b) segments present → `meta.segments` set; (c) transcribe throws → loader throws (not swallow); (d) empty transcript → loader throws `TranscriptionError`.
- **Acceptance criteria:** emits audio-tagged chunk; fail-fast typed error; segments in meta when available.
- **DoD:** unit green.
#### Concurrency tests
(none — single-threaded) — a per-file transform; no shared mutable state.

### T2.2 — register audio MIMEs + modality + selection
- **Why this step:** wire the loader into the real upload path so an audio upload is accepted + tagged.
- **Files to edit:** `packages/api/src/server/ingest/file-to-text.ts` — add audio MIMEs (`audio/mpeg`, `audio/wav`, `audio/x-wav`, `audio/mp4`, `audio/x-m4a`, `audio/webm`, `audio/ogg`, `audio/flac`) → `createAudioLoader` in `MIME_TO_LOADER`; add the same MIMEs → `'audio'` in `MODALITY_BY_MIME`.
- **Deep dependency analysis:** `SUPPORTED_MIMES` + the 422 body derive from `MIME_TO_LOADER` automatically (`file-to-text.ts:47-55`); `mimeToContentType` (M0) already threads modality end-to-end (proven by M0 tests). So this task is registry + modality only.
- **TDD:** unit — `mimeToContentType('audio/mpeg')==='audio'`; `isSupportedMime('audio/mpeg')` true; `SUPPORTED_MIMES` includes the audio set.
- **Acceptance criteria:** audio MIMEs accepted + mapped to `createAudioLoader` + `'audio'` modality.
- **DoD:** unit green; the M0 modality path (already tested) now carries `'audio'`.
#### Concurrency tests
(none — single-threaded) — static registry maps; pure functions.

## Phase 3 — Integration proof (real Postgres) + SDK/OpenAPI

### T3.1 — real-PG end-to-end proof + typed-error 422 + answer-quality over audio
- **Why this step:** the milestone's north-star metric; proves audio → transcript → audio-tagged chunks → filter against real PG, plus the typed-error 422 and answer-quality over audio chunks.
- **Files to edit:** `packages/core/tests/integration/retrievers/audio-transcription.integration.test.ts` (NEW); `packages/api/src/server/ingest/file-to-text.test.ts` (audio MIME + typed-error unit).
- **Deep dependency analysis:** reuses the M0 pipeline harness (createAnswerPipeline with the audio loader + stub transcribe + stub embedder) + the M0 modality-filter path.
- **TDD (RED → GREEN):** RED — write the integration assertions first (they fail with no audio loader). GREEN — the Phase 1/2 code makes them pass. Assertions: ingest an audio buffer via the pipeline (stub transcribe → deterministic transcript) → `SELECT content_type FROM chunks` = `'audio'`; retrieval `filter={content_type:{$eq:'audio'}}` returns the transcript chunks; a co-ingested text doc stays `'text'` and is excluded. Plus: `self_check`/`corrective` (answer-quality) run over the audio-sourced chunks and still succeed. Plus (api unit): an audio loader whose `transcribe` throws → `fileToText` → `422 file_parse_error` (never 500).
- **Acceptance criteria:** audio chunks `content_type='audio'`, modality-filterable; typed-error 422; answer-quality works over audio chunks.
- **DoD:** the new integration test green against `therag_pgvector`.
#### Concurrency tests
(none — single-threaded) — sequential ingest-then-retrieve.
#### Failure scenarios
Covered above (§ Failure scenarios): transcribe throws → 422; empty transcript → typed error; abort → no retry.

### T3.2 — SDK + OpenAPI + CHANGELOG
- **Why this step:** the ingest surface now accepts audio; consumers must see it.
- **Files to edit:** SDK supported-mimes / OpenAPI supported-mime enum if one exists (derive from `SUPPORTED_MIMES`); `CHANGELOG.md`.
- **Deep dependency analysis:** `SUPPORTED_MIMES` is the single source; if the OpenAPI/SDK reflect it dynamically, no change beyond the registry; if hardcoded, update to include audio.
- **TDD:** if there's an OpenAPI contract test asserting supported mimes, extend it; else assert `SUPPORTED_MIMES` includes audio (covered by T2.2).
- **Acceptance criteria:** the public supported-mime surface includes audio; CHANGELOG updated.
- **DoD:** contract/OpenAPI test green; CHANGELOG entry present.
#### Concurrency tests
(none — single-threaded) — doc/spec surface.

## Coverage Matrix

| Goal claim | Task(s) |
|---|---|
| `TranscriptionProvider` port (stub + OpenAI) | T1.1, T1.2 |
| audio loader emits `content_type='audio'` (+ segments when available) | T2.1 |
| audio MIMEs registered + modality wired | T2.2 |
| transcript flows through chunk→embed→store, chunks `content_type='audio'` | T2.1 + T3.1 |
| failure is a typed error (never 500) | T2.1 (throw) + T3.1 (422 assert) |
| real-PG proof + modality filter | T3.1 |
| self_check/corrective no-regression over audio chunks | T3.1 |
| SDK + OpenAPI + CHANGELOG | T3.2 |
| zero new deps | (deps-audit; no package.json dep change) |

## Global Definition of Done

- [ ] `pnpm -r test` green (unit + integration incl. the new real-PG audio proof).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean (0 warnings on touched files).
- [ ] No new runtime dependency (`package.json` deps delta empty — deps-audit confirms).
- [ ] Transcription failure → `422 file_parse_error`, never a 500 (negative test).
- [ ] `CHANGELOG.md [Unreleased]` updated (Added: audio ingest via Whisper transcription).
- [ ] SDK/OpenAPI supported-mime surface includes audio.
- [ ] `/code-quality` = PASS/PASS_WITH_CAVEATS; `/review` = READY_TO_MERGE.
- [ ] File-size budget: no touched file exceeds 500 LoC.

## Final Phase — Integration Validation

Run the full chain: `pnpm -r test && pnpm -r typecheck && pnpm -r lint`, the real-PG integration
suite, and `/code-quality`. The plan is not complete until an audio ingest lands `content_type='audio'`
chunks that are modality-filterable against real Postgres and every Global DoD box is checked.

## Followups (out of scope, logged)

- Segment-boundary chunking (one chunk per transcript segment) + per-chunk timestamps in `chunks.metadata`.
- Async-worker transcription for large audio (survive request timeout; #74 retry).
- M2 (video) reuses this `TranscriptionProvider` for the audio track.
