# Blueprint — Video indexing (video-loader + FrameSampler) — ROADMAP-v2 M2

**Slug:** `video-indexing`
**Date:** 2026-07-08
**Milestone:** ROADMAP-v2 M2
**Verdict target:** SHIPPABLE_WITH_CAVEATS — internal-heavy (reuses M1 transcription + M0 OCR + M0 modality wiring); the one external decision (frame extraction) is resolved to a system-ffmpeg subprocess with zero npm deps.

## Research question

How should looprag ingest short video clips — audio track transcribed (reusing M1), visual track
sampled to key-frames → OCR → text (reusing M0), honoring `VideoModeSchema`, chunks tagged
`content_type='video'` with an audio-vs-visual sub-hint — without a copyleft dependency and reusing
existing seams?

## Baseline (verified file:line)

| Seam | Anchor | State |
|---|---|---|
| M1 `TranscriptionProvider` | `packages/core/src/domain/transcription/index.ts:1-19` | port + stub + OpenAI Whisper; audio-loader self-build pattern at `audio-loader.ts:37-43` |
| M0 OCR `recognize` seam | `packages/core/src/domain/loaders/ocr-loader.ts:34-36` | injectable Buffer→text; reused per frame |
| modality wiring (M0) | `packages/api/src/server/ingest/file-to-text.ts:84-100` (`MODALITY_BY_MIME`) + `:34-64` (`MIME_TO_LOADER`, `audioLoaderFor`) | add video MIMEs → `'video'` + `videoLoaderFor` |
| loaderMap DI seam (M1) | `file-to-text.ts:109` (`fileToText(..., loaderMap = MIME_TO_LOADER)`) | thread the mode-carrying video loader for tests + mode selection |
| `VideoModeSchema` | `packages/core/src/contract/document/mode.ts:11` | `['audio_only','video_only','audio_video']` — inert scaffold; multipart handler never reads it (`documents.ts:162-209`) |
| `LoadedChunkMeta` | `packages/core/src/domain/loaders/types.ts:9-31` | has `contentType?`, `segments?`; NO audio-vs-visual field → add `mediaTrack?` |
| upload size cap | `packages/api/src/server/handlers/_internal/helpers.ts:79` (`MAX_RAW_CONTENT_BYTES` 10 MB) | video>10MB → 413 (`documents.ts:178`) — M2 = short clips |
| OpenAI accepts video containers | `openai/resources/audio/transcriptions.d.ts` ("mp4 … webm") | the audio track passes the VIDEO buffer straight to Whisper — **no ffmpeg for audio** |
| ffmpeg availability | `/usr/bin/ffmpeg` v4.4.2 (dev/CI) | present → real-extraction evidence test can run (gated) |

## ADRs

### D1 — frame extraction via SYSTEM ffmpeg subprocess, NOT bundled; zero new npm deps
ffmpeg decodes video (Rule 9 — never hand-roll a decoder). But `ffmpeg-static` bundles a **GPL-3**
binary (johnvansickle full x264/x265 build) → copyleft-fatal in a proprietary artifact; `@ffmpeg/ffmpeg`
is browser-first WASM with the license still inherited. **Decision:** invoke the operator's
**system-installed `ffmpeg` via `child_process.spawn`** (stdlib) — "mere aggregation" / arm's-length,
not a derivative work (GNU GPL FAQ `MereAggregation`). No npm dependency added (`fluent-ffmpeg` is
MIT but near-abandoned — a thin owned spawn is more parsimonious). ffmpeg is an **optional runtime
dependency**: absent → the visual track fails fast with a typed `FrameExtractionError` (→ 422).
**Alternatives:** `ffmpeg-static` (GPL bundle) — rejected (license); `fluent-ffmpeg` (abandoned wrapper) — rejected (dep + maintenance); WASM — rejected (browser-first, license). Route through `/deps-audit`.
**Legal caveat (honest):** the mere-aggregation reading is industry consensus but counsel should confirm against looprag's exact distribution model; documented as a risk.

### D2 — audio track needs NO ffmpeg: pass the video buffer to the M1 TranscriptionProvider
OpenAI Whisper accepts mp4/webm containers and extracts audio server-side
(`transcriptions.d.ts`). So `audio_only`/`audio_video` transcribe the VIDEO buffer directly
(filename/mimeType = the video's, ADR D6 from M1). ffmpeg is ONLY exercised for the visual track.
**Alternatives:** extract audio with ffmpeg then transcribe — rejected (needless ffmpeg dependency for the audio path; OpenAI already does it).

### D3 — `FrameSampler` port (DIP, stubbable), mirrors `TranscriptionProvider`
`sample(video: Buffer, opts?: { maxFrames? }): Promise<Buffer[]>` (frame PNG buffers). Default
`createFfmpegFrameSampler` writes the buffer to a temp file (screenshots need a seekable file, not a
pipe), spawns ffmpeg to extract K evenly-spaced frames to a temp dir, reads them back, and
`fs.rm(dir,{recursive,force})` in `finally` (runs on success/error/kill). Bounded: `maxFrames`
(default 8) + a timeout + SIGKILL watchdog + a mandatory error handler. Tests inject a FAKE sampler
(deterministic frame buffers) — no ffmpeg in CI.
**Alternatives:** inline ffmpeg in the loader — rejected (untestable, not stubbable).

### D4 — visual track is OCR-only (reuse M0 `recognize` seam), no vision-captioning
Each sampled frame Buffer → the M0 OCR `recognize` seam → text. Peers (llama-index core reader, r2r)
do **audio-only** for video; a sampled-frames→OCR visual track is already ahead of the baseline.
Vision-caption (a new LLM call per frame) is YAGNI — a documented followup.
**Alternatives:** vision-caption model per frame — deferred (cost + a new provider; OCR reuses M0).

### D5 — `content_type='video'` + per-chunk `mediaTrack` ('audio'|'visual'); mode wiring via the loaderMap seam
Both tracks' chunks are `content_type='video'` (M0 column); a new `LoadedChunkMeta.mediaTrack`
distinguishes origin. The caller `video` mode threads from the multipart form →
`parseMultipartUpload` → a `videoLoaderFor(mode)` closure → `fileToText`'s existing `loaderMap` DI
seam (no `Loader`-interface change, mirrors M1's ext/mime threading). Default `audio_video`.
**Alternatives:** add a `mode` param to `fileToText` — rejected (the loaderMap seam already exists).

### D6 — fail-fast, bounded, short-clip upload-path only
Failure (ffmpeg absent/decode error/timeout, or both tracks empty) → typed error → `422`
(M1 ADR D4 pattern), never 500. Succeed if EITHER track yields text. Bounded frame budget. Large
video via async worker is a documented followup (mirrors M1). 10 MB cap already enforced (413).

## Coverage Corner 1 — Integration tests
Real-PG proof (mirrors M1 T3.1): a video ingest via the pipeline with a FAKE frame sampler
(deterministic frames) + STUB transcribe + STUB OCR → chunks `content_type='video'`, `mediaTrack`
audio vs visual per mode → modality-filtered retrieval. Plus a GATED real-ffmpeg test (skipped if
ffmpeg absent) proving `createFfmpegFrameSampler` extracts N frames from a tiny generated clip.

## Coverage Corner 2 — Dependencies
**Zero new npm dependencies.** Frame extraction = system `ffmpeg` via stdlib `child_process`
(optional runtime dep, not npm). Audio = the already-declared `openai`. OCR = the already-declared
`tesseract.js`. `/deps-audit` records the system-ffmpeg optional dep + the license rationale (D1).

## Coverage Corner 3 — Tools
- Frame extraction: `ffmpeg -i in.mp4 -vf fps=… out-%03d.png` (or `-frames:v`), via `spawn`.
- Transcription: the M1 OpenAI provider (accepts mp4/webm).
- OCR: the M0 tesseract `recognize` seam.
- Test runner: vitest (unit with fakes; integration real-PG gated by `LOOPKNOWLEDGE_PG_URI`; real-ffmpeg gated by ffmpeg-on-PATH; real-OpenAI gated by `OPENAI_API_KEY`).

## Coverage Corner 4 — Techniques
- **Buffer → temp seekable file → ffmpeg frames → Buffer[] → cleanup in finally** (D3).
- **Video-buffer straight to Whisper** for the audio track (D2).
- **Mode dispatch:** `audio_only` → transcribe only; `video_only` → frames→OCR only; `audio_video` → both, chunks interleaved with `mediaTrack`.
- **Bounded + fail-fast:** maxFrames, timeout+SIGKILL, typed error → 422.

## Prior Art & Related Work
- **llama-index** `VideoAudioReader` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-file/llama_index/readers/file/video_audio/base.py:22-78`) — audio-only (pydub extract → whisper), no visual frames. `docs/examples/multi_modal/multi_modal_video_RAG.ipynb` — visual frames via moviepy (=ffmpeg) at fps=0.2.
- **r2r** — no true video parser (`r2r/py/core/parsers/media/audio_parser.py` audio-only; GIF→ImageParser at `.../ingestion/r2r/base.py:59`).
- **In-repo** — M1 transcription, M0 OCR + modality wiring, the `loaderMap`/`audioLoaderFor` M1 patterns.

## Open questions (→ resolved in the plan)
- Frame budget default → **8 frames** (bounded; overridable). Documented.
- Both-tracks-empty vs either → **succeed if either track yields text; fail only if both empty**.
- Large-video async worker → **deferred followup** (upload path = short clips, 10 MB cap).
- Vision-caption → **deferred followup** (OCR-only for M2).
