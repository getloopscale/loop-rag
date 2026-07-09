---
slug: video-indexing
milestone_id: M2
roadmap: ROADMAP-v2.md
created_at: 2026-07-08
goal: Ingest short video clips — audio track transcribed (reuse M1), visual track sampled to frames via system ffmpeg then OCR'd (reuse M0) — honoring VideoModeSchema, chunks tagged content_type='video' with an audio-vs-visual mediaTrack, proven against real Postgres.
---

# Plan — Video indexing (video-loader + FrameSampler) — ROADMAP-v2 M2

## Context

ROADMAP-v2 M2, built on M0 (`content_type`) + M1 (audio transcription). Adds a video loader that,
per the caller's `VideoModeSchema` mode, transcribes the audio track (reusing the M1
`TranscriptionProvider` — OpenAI Whisper accepts mp4/webm, so no ffmpeg for audio) and/or samples
key-frames from the visual track (a new `FrameSampler` port whose default invokes the operator's
system `ffmpeg` via a subprocess — zero npm deps, no copyleft bundle) then OCRs each frame (reusing
the M0 `recognize` seam). Chunks are tagged `content_type='video'` with an audio-vs-visual
`mediaTrack`. Grounded in the discovery blueprint
`.claude/knowledge-base/discoveries/blueprints/video-indexing-blueprint.md` (ADR D1 system-ffmpeg
not-bundled; D2 audio-via-OpenAI; D3 FrameSampler port; D4 OCR-only; D5 mode wiring; D6 fail-fast).

Complies with `.claude/rules/architecture.md` (DIP — `FrameSampler` is a domain port, the ffmpeg
impl an adapter), `.claude/rules/testing.md` (fakes for determinism + real-PG + gated real-ffmpeg),
`.claude/rules/error-handling.md` (typed error, fail-fast → 422), and Rule 9/KISS (reuse M1
transcription + M0 OCR + system ffmpeg; no reinvented decoder, no GPL bundle).

## Goal

Add a `FrameSampler` port (fake + system-ffmpeg impl) and a video loader registered for video MIMEs
that, per `VideoModeSchema`, produces `content_type='video'` chunks with a `mediaTrack` sub-hint —
verified by a green `pnpm -r test` including a new real-PG integration test.

**Metric:** the new real-PG integration test passes — ingest a video buffer via the pipeline with a
fake frame sampler + stub transcribe + stub OCR → `SELECT content_type FROM chunks` = `'video'` →
retrieval with `filter={content_type:{$eq:'video'}}` returns the chunks, with `mediaTrack` audio and
visual present per the `audio_video` mode.

## Baseline Context

### Files that will be touched

| File | LoC | Role |
|---|---|---|
| `packages/core/src/domain/frame-sampling/types.ts` | NEW | `FrameSampler` port + `FrameExtractionError` |
| `packages/core/src/domain/frame-sampling/stub-frame-sampler.ts` | NEW | deterministic fake |
| `packages/core/src/domain/frame-sampling/ffmpeg-frame-sampler.ts` | NEW | system-ffmpeg subprocess impl |
| `packages/core/src/domain/frame-sampling/index.ts` | NEW | barrel |
| `packages/core/src/domain/loaders/video-loader.ts` | NEW | mode-dispatching video loader |
| `packages/core/src/domain/loaders/types.ts` | ~40 | `LoadedChunkMeta` + `mediaTrack?` |
| `packages/core/src/domain/loaders/index.ts` | ~14 | export `createVideoLoader` |
| `packages/core/package.json` exports | — | expose `@usetheo/rag/frame-sampling` |
| `packages/api/src/server/ingest/file-to-text.ts` | ~130 | register video MIMEs (`videoLoaderFor`) + `MODALITY_BY_MIME` video→`'video'` |
| `packages/api/src/server/handlers/documents.ts` | ~750 | multipart path reads the optional `video` mode + threads it via the `loaderMap` seam |

### Current callers / dependents

- `MIME_TO_LOADER` consumed by `fileToText` (`file-to-text.ts:102`), called by `parseMultipartUpload` (`documents.ts:183`).
- M1 `TranscriptionProvider` (`transcription/index.ts`) — the video audio track delegates here.
- M0 OCR `recognize` (`ocr-loader.ts:34`) — the visual track OCRs each frame with it.
- `LoadedChunkMeta` produced by loaders → chunker → `chunks` insert; `content_type` threaded by M0.
- `mimeToContentType` (`file-to-text.ts:98`) called at `documents.ts:207`.

### Domain glossary

- *FrameSampler* — a DIP port: video bytes → an array of frame image buffers.
- *media track* — `audio` (transcript) or `visual` (frame-OCR) origin of a chunk.
- *VideoMode* — `audio_only | video_only | audio_video` (`mode.ts:11`).
- *system ffmpeg* — the operator's ffmpeg binary, invoked via `child_process.spawn` (optional dep).

### Architecture boundaries affected

`FrameSampler` is a new domain port (`frame-sampling/`); the ffmpeg impl is its adapter (spawns a
subprocess). The video loader is a domain `Loader` composing the M1 transcription port + M0 OCR seam
+ the FrameSampler. Registration at the api ingest boundary (`MIME_TO_LOADER`). No inner→outer
import; ffmpeg is invoked via stdlib `child_process`. Complies with `architecture.md` §2.

## Prior Art & Related Work

- **llama-index** `VideoAudioReader` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-file/llama_index/readers/file/video_audio/base.py:22-78`) — audio-only; visual-frame cookbook uses moviepy(=ffmpeg) at fps=0.2.
- **r2r** — no true video parser (`.claude/knowledge-base/references/r2r/py/core/parsers/media/audio_parser.py` audio-only).
- **In-repo** — M1 transcription (`transcription/`), M0 OCR (`ocr-loader.ts`) + modality wiring (`file-to-text.ts`), the M1 `loaderMap`/`audioLoaderFor` patterns.

## ADRs

### D1 — frame extraction via SYSTEM ffmpeg subprocess, NOT bundled; zero new npm deps
`ffmpeg-static` bundles a GPL-3 binary (copyleft-fatal for a proprietary artifact); the loader spawns
the operator's system `ffmpeg` via stdlib `child_process` (arm's-length "mere aggregation"). ffmpeg
is an OPTIONAL runtime dep — absent → typed `FrameExtractionError` → 422. **Alternatives:** `ffmpeg-static` (GPL bundle) rejected; `fluent-ffmpeg` (abandoned MIT wrapper) rejected; WASM rejected. **Cites:** Rule 9, `architecture.md` §2. Route through `/deps-audit`.

### D2 — audio track needs NO ffmpeg: pass the video buffer to the M1 TranscriptionProvider
OpenAI Whisper accepts mp4/webm containers (`transcriptions.d.ts`) and extracts audio server-side; the
audio track transcribes the video buffer directly (filename/mimeType = the video's, M1 ADR D6).
**Alternatives:** ffmpeg audio extract then transcribe — rejected (needless ffmpeg for the audio path).

### D3 — `FrameSampler` port (DIP, stubbable), mirrors `TranscriptionProvider`
`sample(video, opts?): Promise<Buffer[]>`; default `createFfmpegFrameSampler` writes a temp seekable
file, spawns ffmpeg for K frames, reads them back, cleans up in `finally`, bounded by `maxFrames` +
timeout + SIGKILL. Tests inject a fake sampler. **Alternatives:** inline ffmpeg in the loader — rejected (untestable).

### D4 — visual track is OCR-only (reuse M0 `recognize`), no vision-captioning
Each frame → the M0 OCR seam → text. Peers do audio-only, so OCR-visual is already ahead; vision-caption
is a followup. **Alternatives:** vision-caption per frame — deferred (new provider + cost).

### D5 — `content_type='video'` + per-chunk `mediaTrack`; mode via the loaderMap seam
Both tracks' chunks are `content_type='video'`; a new `LoadedChunkMeta.mediaTrack` ('audio'|'visual')
records origin. The multipart handler reads the optional `video` mode and threads it via a
`videoLoaderFor(mode)` closure into `fileToText`'s existing `loaderMap` DI seam (no interface change).
Default `audio_video`. **Alternatives:** add a mode param to `fileToText` — rejected (loaderMap exists).

### D6 — fail-fast, bounded, short-clip upload-path only
Failure (ffmpeg absent/decode/timeout, or both tracks empty) → typed error → 422 (M1 ADR D4), never
500. Succeed if EITHER track yields text. Large video via async worker is a documented followup
(10 MB cap already 413s big files). **Alternatives:** best-effort skip — rejected (Rule 8 fail-fast).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| ffmpeg system dependency (must be on PATH in dev/CI/container) | MEDIUM | Optional dep; visual track fails fast with a typed error if absent; audio_only mode needs no ffmpeg; documented in README/deps-audit | impl |
| ffmpeg licensing (GPL/LGPL) in a proprietary product | MEDIUM | System-invoked, NOT bundled (arm's-length, mere aggregation); `ffmpeg-static` explicitly rejected; documented for counsel | impl |
| Heavy synchronous work at upload (ffmpeg + N OCR + transcription) | MEDIUM | Bounded frame budget (maxFrames default 8) + ffmpeg timeout + SIGKILL + the 10 MB cap; async-worker large-video is a followup | impl |
| Temp-file leak on ffmpeg failure/kill | HIGH | `fs.mkdtemp` + `fs.rm(dir,{recursive,force})` in `finally` (runs on success/error/kill); unit test asserts cleanup | impl |
| A video failure could surface as a 500 | HIGH | Typed `FrameExtractionError`/`TranscriptionError` → `fileToText` wraps → 422; negative test asserts 422 | impl |

## Unresolved Questions

- Frame budget default → **resolved: 8 frames**, overridable. Both-tracks-empty → **resolved: fail
  only if both empty; succeed if either yields text**. (none open at implement time.)

## Failure scenarios (external I/O — ffmpeg subprocess + OpenAI)

- ffmpeg absent / non-zero exit / decode error → `FrameExtractionError` → 422. Test: fake spawn
  rejects / exits non-zero → the sampler throws; the loader (video_only) throws; `fileToText` → 422.
- ffmpeg hang → timeout + SIGKILL → `FrameExtractionError`. Test: fake spawn never resolves →
  watchdog fires (inject a short timeout).
- OpenAI transcription failure → `TranscriptionError` (M1) → 422.
- Both tracks empty → typed error → 422; either non-empty → success.
- Temp dir always removed (success/error/kill) — asserted.

## Dependency Graph

```
Phase 1 (FrameSampler port + ffmpeg impl) ──▶ Phase 2 (video loader + mode + MIME wiring) ──▶ Phase 3 (real-PG proof + SDK/OpenAPI)
   T1.1 port+fake ──▶ T1.2 ffmpeg impl          T2.1 loader ──▶ T2.2 registry+mode
```

## Phase 1 — FrameSampler port + implementations

### T1.1 — `FrameSampler` port + `FrameExtractionError` + fake sampler
- **Why this step:** the DIP seam the video loader depends on; the fake makes all downstream tests deterministic (no ffmpeg).
- **Files to edit:** `packages/core/src/domain/frame-sampling/types.ts` (NEW — port, `FrameExtractionError`), `stub-frame-sampler.ts` (NEW), `index.ts` (NEW), `packages/core/package.json` (add `@usetheo/rag/frame-sampling` export).
- **Deep dependency analysis:** mirrors `transcription/types.ts` (`TranscriptionError` shape) + `createStubTranscriptionProvider`. No consumers yet (T2.1 is first).
- **TDD:** unit — `createStubFrameSampler({ frames: [buf1, buf2] }).sample(video)` resolves those buffers; empty input → typed `FrameExtractionError`.
- **Acceptance criteria:** port compiles; fake deterministic; typed error.
- **DoD:** unit green; typecheck clean.
#### Concurrency tests
(none — single-threaded) — a pure port + deterministic fake; no shared state.

### T1.2 — system-ffmpeg frame sampler
- **Why this step:** the real capability — extract frames from a video buffer via the operator's ffmpeg.
- **Files to edit:** `packages/core/src/domain/frame-sampling/ffmpeg-frame-sampler.ts` (NEW), `index.ts`.
- **Deep dependency analysis:** stdlib `child_process.spawn` + `fs/promises` + `os.tmpdir`. Writes the buffer to `mkdtemp` temp file, spawns `ffmpeg -i <in> -vf fps=… -frames:v <K> <dir>/f-%03d.png`, reads the PNGs back as Buffers, `fs.rm(dir,{recursive,force})` in `finally`. Bounded: `maxFrames` (default 8), a timeout that SIGKILLs, a mandatory error handler. Injectable `spawn` seam for tests.
- **TDD:** unit with an injected fake `spawn` — (a) asserts the ffmpeg argv (input, fps/frames, output pattern); (b) non-zero exit / spawn error → `FrameExtractionError`; (c) the temp dir is removed even on failure (assert via an injected fs spy or a temp-root check); (d) timeout → SIGKILL → `FrameExtractionError`. Plus a GATED real-ffmpeg test (skipped when ffmpeg absent) that extracts ≥1 frame from a tiny ffmpeg-generated clip.
- **Acceptance criteria:** real frames from a real clip (gated); typed error on absent/fail/timeout; temp cleanup always.
- **DoD:** unit green; the gated real-ffmpeg test green where ffmpeg is present.
#### Concurrency tests
(none — single-threaded) — one subprocess per call; temp dir is per-invocation (`mkdtemp`), no shared mutable state.

## Phase 2 — Video loader + mode + MIME wiring

### T2.1 — `createVideoLoader` (mode dispatch, content_type='video', mediaTrack)
- **Why this step:** the Loader composing transcription (audio) + FrameSampler→OCR (visual) per mode.
- **Files to edit:** `packages/core/src/domain/loaders/video-loader.ts` (NEW), `packages/core/src/domain/loaders/types.ts` (`LoadedChunkMeta` + `mediaTrack?`), `packages/core/src/domain/loaders/index.ts` (export).
- **Deep dependency analysis:** zero-arg-friendly factory (like `audio-loader.ts:36`) with injectable `transcribe?`, `sample?`, `recognize?` seams (defaults self-build the M1 provider / ffmpeg sampler / M0 tesseract). `audio_only`/`audio_video` → transcribe the video buffer (D2) → chunk `mediaTrack='audio'`, `contentType='video'`, segments preserved. `video_only`/`audio_video` → `sample` frames → `recognize` each → chunk(s) `mediaTrack='visual'`, `contentType='video'`. Fail-fast (D6): if the selected mode yields no text from any track → typed error.
- **TDD:** unit with stub transcribe + fake sampler + stub recognize — (a) `audio_only` → one audio-track chunk, `contentType='video'`, `mediaTrack='audio'`; (b) `video_only` → visual chunk(s) from OCR'd frames, `mediaTrack='visual'`; (c) `audio_video` → both tracks present; (d) both tracks empty → throws typed error; (e) frame sampler throws → the loader throws (video_only/audio_video).
- **Acceptance criteria:** correct chunks + tags per mode; fail-fast typed error.
- **DoD:** unit green.
#### Concurrency tests
(none — single-threaded) — sequential per-file transform; the sampler owns its own temp dir per call.

### T2.2 — register video MIMEs + modality + mode threading
- **Why this step:** wire the loader into the real upload path so a video upload is accepted, tagged, and mode-selectable.
- **Files to edit:** `packages/api/src/server/ingest/file-to-text.ts` — add video MIMEs (`video/mp4`, `video/webm`, `video/ogg`, `video/quicktime`) → a `videoLoaderFor(mode?)` factory in `MIME_TO_LOADER`; same MIMEs → `'video'` in `MODALITY_BY_MIME`. `packages/api/src/server/handlers/documents.ts` — `parseMultipartUpload` reads an optional `video_mode` form field (validated by `VideoModeSchema`); when present, the multipart handler passes a `loaderMap` override (`{ ...MIME_TO_LOADER, [mime]: () => createVideoLoader({ mode }) }`) to `fileToText` (the DI seam), else the default (`audio_video`).
- **Deep dependency analysis:** `SUPPORTED_MIMES` + the 422 body derive from `MIME_TO_LOADER` automatically; `mimeToContentType` (M0) threads `'video'` end-to-end (proven by M0/M1). Mode threading reuses the M1 `loaderMap` seam — no `fileToText` signature change beyond what M1 added.
- **TDD:** unit — `mimeToContentType('video/mp4')==='video'`; `isSupportedMime('video/mp4')`; `SUPPORTED_MIMES` includes the video set. Contract — an invalid `video_mode` → 422; a valid mode reaches the loader (assert via the loaderMap override with a fake).
- **Acceptance criteria:** video MIMEs accepted + mapped + `'video'` modality; caller mode honored (default audio_video).
- **DoD:** unit + contract green.
#### Concurrency tests
(none — single-threaded) — static registry maps + pure functions.

## Phase 3 — Integration proof (real Postgres) + SDK/OpenAPI

### T3.1 — real-PG end-to-end proof + typed-error 422 + gated real-ffmpeg
- **Why this step:** the milestone's north-star; proves video → tracks → `content_type='video'` chunks with `mediaTrack` → filter against real PG, plus fail-fast and the real ffmpeg sampler.
- **Files to edit:** `packages/core/tests/integration/retrievers/video-indexing.integration.test.ts` (NEW); `packages/api/src/server/ingest/file-to-text.test.ts` (video MIME + typed-error via the loaderMap seam).
- **Deep dependency analysis:** reuses the M1 pipeline harness (createAnswerPipeline with the video loader + fake sampler + stub transcribe + stub recognize + stub embedder) + the M0 modality-filter path.
- **TDD (RED → GREEN):** RED — write the integration assertions first (fail with no video loader). GREEN — Phases 1/2 make them pass. Assertions: ingest a video buffer (`audio_video`, fake sampler → 2 frames, stub transcribe, stub OCR) → `SELECT content_type FROM chunks` = `'video'`; both `mediaTrack='audio'` and `'visual'` chunks present; retrieval `filter={content_type:{$eq:'video'}}` returns them; a co-ingested text doc stays `'text'` and is excluded. Plus a GATED real-ffmpeg unit (skipped if ffmpeg absent) extracting frames from a tiny generated clip. Plus (api): a video loader whose `sample` throws → `fileToText` → `422 file_parse_error` via the loaderMap seam (no env mutation).
- **Acceptance criteria:** video chunks `content_type='video'`, `mediaTrack` per track, modality-filterable; typed-error 422; real ffmpeg extraction proven where present.
- **DoD:** the new integration test green against `therag_pgvector`.
#### Concurrency tests
(none — single-threaded) — sequential ingest-then-retrieve.
#### Failure scenarios
Covered above (§ Failure scenarios): sampler throws → 422; both tracks empty → typed error; ffmpeg timeout → SIGKILL → typed error; temp cleanup always.

### T3.2 — SDK + OpenAPI + CHANGELOG
- **Why this step:** the ingest surface now accepts video; consumers must see it.
- **Files to edit:** the supported-mime surface (derives from `SUPPORTED_MIMES`); `packages/api/tests/contract/documents-upload.contract.test.ts` (assert `video/mp4` advertised); `CHANGELOG.md`.
- **Deep dependency analysis:** `SUPPORTED_MIMES` is the single source; the OpenAPI/SDK reflect it dynamically (proven in M1).
- **TDD:** contract — the 422 supported list includes `video/mp4`.
- **Acceptance criteria:** video advertised; CHANGELOG updated.
- **DoD:** contract test green; CHANGELOG entry present.
#### Concurrency tests
(none — single-threaded) — doc/spec surface.

## Coverage Matrix

| Goal claim | Task(s) |
|---|---|
| `FrameSampler` port (fake + ffmpeg) | T1.1, T1.2 |
| video loader honors `VideoModeSchema` (audio_only/video_only/audio_video) | T2.1 |
| audio track reuses M1 transcription (no ffmpeg) | T2.1 (D2) |
| visual track = frames→OCR (reuse M0) | T2.1, T1.2 |
| chunks `content_type='video'` + `mediaTrack` audio/visual | T2.1 + T3.1 |
| video MIMEs registered + modality wired + mode threaded | T2.2 |
| failure is a typed error (never 500) | T2.1 + T1.2 (throw) + T3.1 (422) |
| bounded frame budget + temp cleanup + timeout | T1.2 |
| real-PG proof + real-ffmpeg (gated) | T3.1 |
| zero new npm deps (system ffmpeg only) | (deps-audit; no package.json dep change) |
| SDK + OpenAPI + CHANGELOG | T3.2 |

## Global Definition of Done

- [ ] `pnpm -r test` green (unit + integration incl. the new real-PG video proof).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean (0 warnings on touched files).
- [ ] No new npm runtime dependency (`package.json` deps delta empty — deps-audit confirms; system ffmpeg is an optional runtime dep, documented).
- [ ] Video failure → `422 file_parse_error`, never a 500 (negative test).
- [ ] Temp files always cleaned up (unit test).
- [ ] `CHANGELOG.md [Unreleased]` updated (Added: video ingestion via ffmpeg frames + Whisper).
- [ ] SDK/OpenAPI supported-mime surface includes video.
- [ ] `/code-quality` = PASS/PASS_WITH_CAVEATS; `/review` = READY_TO_MERGE.
- [ ] File-size budget: no touched file exceeds 500 LoC.

## Final Phase — Integration Validation

Run the full chain: `pnpm -r test && pnpm -r typecheck && pnpm -r lint`, the real-PG integration
suite (+ the gated real-ffmpeg test), and `/code-quality`. The plan is not complete until a video
ingest lands `content_type='video'` chunks with `mediaTrack` that are modality-filterable against
real Postgres and every Global DoD box is checked.

## Followups (out of scope, logged)

- Async-worker transcription/extraction for large video (survive the 10 MB cap + request timeout).
- Vision-caption per frame (a vision LLM) in addition to OCR.
- Segment-boundary chunking (consume `LoadedChunkMeta.segments`).
- M3 (Hi-res tables/images) is the next milestone.
