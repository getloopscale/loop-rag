# Review: video-indexing (ROADMAP-v2 M2 — video indexing)

**Date:** 2026-07-09
**Reviewers (spawned agents):** 5 — architecture, tests, wiring, cross-validation, domain-data-pipeline
**Findings:** 7 total (BLOCKER: 0, HIGH: 2, MEDIUM: 2, LOW: 3)
**Verdict:** READY_TO_MERGE (after remediation commit `9cf6483`)

## Summary

M2 ships video ingestion end-to-end: an uploaded short clip (`mp4`/`webm`/`ogg`/`quicktime`)
is indexed to searchable text tagged `content_type='video'`. Audio track → OpenAI Whisper
(container passed directly, no ffmpeg — ADR D2). Visual track → system `ffmpeg` frame
sampling (arm's-length `child_process.spawn`, zero npm deps — ADR D1/D3) → OCR (ADR D4). A
caller-selectable `video_mode` form field selects the tracks. Fail-fast typed `422` on
extraction failure (ADR D6).

The initial 5-agent pass returned **3 READY_TO_MERGE** (architecture, wiring,
domain-data-pipeline) and **2 NEEDS_FIXES** (tests, cross-validation), consolidating to
**NEEDS_FIXES**. All blocking findings were remediated in commit `9cf6483`; re-verification
below returns **READY_TO_MERGE**.

## HIGH findings (all remediated)

### F1: video frame sampling had no resolution cap (decode-bomb surface) — SECURITY
- Severity: HIGH
- Found by: domain-data-pipeline (also flagged by architecture as a resource concern)
- File: `packages/core/src/domain/frame-sampling/ffmpeg-frame-sampler.ts`
- Evidence: `-vf` was `fps=1` only. A small malformed container can declare a huge
  resolution; ffmpeg would decode full-size frames into memory, `maxFrames` bounding count
  but not per-frame size.
- Remediation (`9cf6483`): added a `maxDimension` option (default 1280px) threaded into the
  filtergraph as `fps=1,scale=${maxDimension}:${maxDimension}:force_original_aspect_ratio=decrease`,
  downscaling each frame to fit within `maxDimension²`. Covered by a `maxDimension:640`
  argv test + an updated argv assertion. Logged under CHANGELOG `### Security`.
- Status: RESOLVED

### F2: the `invalid_video_mode → 422` branch had zero test coverage
- Severity: HIGH
- Found by: cross-validation (plan T2.2 AC) + tests
- File: `packages/api/src/server/handlers/documents.ts:186-193`
- Evidence: `VideoModeSchema.safeParse` failure returns `422 invalid_video_mode` before any
  loader runs, but no test exercised it — an untested error boundary.
- Remediation (`9cf6483`): added a contract test posting a video upload with a bogus
  `video_mode` → asserts `422` + `error: 'invalid_video_mode'` (short-circuits ahead of
  `fileToText`, so no ffmpeg/Whisper needed) + a guard test asserting `video_mode` is
  ignored for a non-video MIME.
- Status: RESOLVED

## MEDIUM findings (all remediated)

### F3: temp-dir cleanup was asserted only on the non-zero-exit path
- Severity: MEDIUM
- Found by: tests
- File: `packages/core/src/domain/frame-sampling/frame-sampling.test.ts`
- Remediation (`9cf6483`): the timeout/SIGKILL test now also asserts `existsSync(outDir) === false`,
  proving the `finally` cleanup runs on the timeout path.
- Status: RESOLVED

### F4: `audio_only` empty-transcript fail-fast branch (ADR D6) untested
- Severity: MEDIUM
- Found by: tests + cross-validation
- File: `packages/core/src/domain/loaders/video-loader.test.ts`
- Remediation (`9cf6483`): added a test asserting `audio_only` with a whitespace-only
  transcript throws with an `empty transcript` detail.
- Status: RESOLVED

## LOW findings (accepted / documented followups)

### F5: per-chunk `mediaTrack` is not persisted to a stored column
- Severity: LOW
- Found by: domain-data-pipeline
- Rationale: the recursive chunker merges heterogeneous chunks, so a per-stored-chunk
  `mediaTrack` column would need a track-aware chunker. `mediaTrack` IS distinguished at
  the loader level (proven by `video-loader.test.ts`); the integration test header documents
  the non-persistence honestly. Deferred followup, not a blocker for M2 (the DoD asks for
  `content_type='video'` + meta distinguishing tracks at the loader, both satisfied).

### F6: no concurrency limiter around ffmpeg subprocesses
- Severity: LOW
- Found by: architecture
- Rationale: each request bounds cost via `maxFrames` + the resolution cap + a
  SIGKILL timeout. A global concurrency limiter is a platform-level throughput concern
  (many concurrent uploads), best handled where the worker pool is sized — documented
  followup, out of M2 scope.

### F7: SIGKILL is fire-and-forget (does not await child exit before rejecting)
- Severity: LOW
- Found by: architecture
- Rationale: rejecting promptly on timeout is deliberate — the OS reaps the killed child;
  awaiting exit would delay error surfacing. Accepted.

## Re-verification (post-remediation, evidence)

| Gate | Result |
|---|---|
| `pnpm run typecheck` (workspace) | PASS — 4/4 packages |
| core lint (`eslint`) | clean |
| api lint (`eslint`) | 0 errors (6 pre-existing warnings, none in M2 files) |
| core unit (`vitest.contract`) | 620 passed (+2 M2 remediation) |
| core integration (`vitest.integration`, PG :5433) | 283 passed, 8 skipped |
| api contract | 1152 passed, 3 todo (+2 M2 remediation) |
| api integration (PG :5433) | 138 passed |
| `/code-quality video-indexing` | PASS (score_cap 100, zero hard caps) |

## Cross-validation summary

- Plan tasks: 3 phases (T1 FrameSampler port, T2 video loader + MIME/mode wiring, T3 e2e).
- Fully implemented: all 3 phases (commits `fe43df7`, `62f2812`, `ada61ff` + remediation `9cf6483`).
- Global DoD: `content_type='video'` persisted (real-PG e2e); zero new npm deps; no touched
  file exceeds 500 LoC EXCEPT `documents.ts` (774 LoC) — a **pre-existing** budget breach
  not introduced by M2 (M2 added ~10 lines); flagged as an existing-debt followup, not an M2
  regression.

## Spawned agents (audit trail)
- architecture — READY_TO_MERGE
- tests — NEEDS_FIXES (F2/F3/F4) → resolved
- wiring — READY_TO_MERGE
- cross-validation — NEEDS_FIXES (F2/F4) → resolved
- domain-data-pipeline — READY_TO_MERGE (F1 raised)

## Handoff decision

**READY_TO_MERGE.** All BLOCKER/HIGH/MEDIUM findings resolved in `9cf6483`; full canonical
regression green; `/code-quality` PASS. Two LOW followups (track-aware chunker for persisted
`mediaTrack`; ffmpeg concurrency limiter) and one pre-existing `documents.ts` LoC-budget
breach are documented for a future slice — none block M2.
