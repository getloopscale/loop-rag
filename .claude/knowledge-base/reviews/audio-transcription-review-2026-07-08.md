# Review: audio-transcription (ROADMAP-v2 M1)

**Date:** 2026-07-08
**Reviewers (spawned agents):** 5 parallel (architecture, tests, security/resource, cross-validation, wiring)
**Verdict:** READY_TO_MERGE

## Verdict trail

| Round | Agents | Outcome |
|---|---|---|
| 1 — parallel review | 5 (architecture, tests, security, cross-validation, wiring) | NEEDS_FIXES — 1 HIGH (signal) + 1 HIGH (dropped 422 test) + 3 MEDIUM |
| 2 — remediation | — | all HIGH + MEDIUM (bar the DoD-mandated forward-compat field) fixed + tested |
| Final | — | **READY_TO_MERGE** |

## Findings and resolutions

### HIGH-1 — `signal` passed in the request body, not RequestOptions (architecture)
`openai-transcription-provider.ts` put `signal` inside the transcription request `body`. The
OpenAI SDK signature is `create(body, options?)` with `signal` in `options` — so it was serialized
as a form field and **mid-flight cancellation was silently non-functional**. The structural client
seam (`create(body)`, one arg) hid it from the type system.
**Fix:** the seam gained the `options` param; `signal` now goes in RequestOptions (2nd arg), matching
the embedder idiom. Test asserts `create.mock.calls[0][1].signal` is the passed signal and
`body.signal` is undefined.

### HIGH-2 — the plan's promised direct "audio failure → 422" test was dropped (cross-validation)
The flaky env-mutation test was removed (correct) but replaced with only a prose transitive
argument — the milestone's own top-risk (transcription-failure-as-500) shipped with no test driving
an audio failure through `fileToText`.
**Fix:** added a `loaderMap` DI seam to `fileToText` (production callers use the default registry) +
a test injecting a throwing audio loader through the real dispatch+wrap path → `FileParseError`, plus
an audio happy-path test. No global env mutation.

### MEDIUM — ADR D6 partial: the upload MIME never reached `toFile` (cross-validation)
Every audio upload was sent to Whisper as `audio.mp3` (the provider hard-defaulted the filename).
**Fix:** threaded `filename` + `mimeType` per-MIME via `audioLoaderFor()` → `createAudioLoader` →
provider → `toFile(buf, name, { type })`. Test asserts the `File` carries the real name + type.

### MEDIUM — no request timeout (security/resource)
The OpenAI client had no `timeout` (SDK default 10 min × 2 retries ≈ 30 min request hold on a
degraded upstream).
**Fix:** a 120 s `timeout` (`LOOPKNOWLEDGE_TRANSCRIPTION_TIMEOUT_MS` override) on the client.

### MEDIUM — mapResponse malformed-shape branches untested (tests)
**Fix:** added negatives — null response → typed error; missing `text` → `''`; malformed segment
(missing `end`) → dropped, not a crash.

### MEDIUM — dead `LoadedChunkMeta.segments` field (wiring)
Kept: it is **DoD-mandated** ("segment timestamps in meta when the provider returns them") and a
documented forward-compat seam consumed by the logged segment-boundary-chunking followup (the same
pattern as M0's `content_type` field before M0 consumed it). Non-blocking per the reviewer.

## Non-findings verified (security agent)
- Zero new runtime deps (openai already declared). Secret handling clean (key env-only, never
  logged; error context carries only `{ model }` / `{ length }`). Error opacity correct (422 detail
  is `err.message`, never the upstream body). Tenant isolation preserved (reuses M0 modality wiring).
  No SSRF/injection (filename is a fixed hint, not user-derived). File size hard-capped (10 MB <
  OpenAI's 25 MB) before transcription.

## Quality gates (final — canonical runners)

| Gate | Result |
|---|---|
| typecheck (core/api/sdk/mcp) | ✅ 4/4 |
| core unit (`pnpm test`) | ✅ 604 |
| core integration (real PG, `pnpm test:integration`) | ✅ 285 / 4 skipped |
| api contract (`pnpm test`) | ✅ 1145 / 3 todo |
| api integration (real PG, `pnpm test:integration`) | ✅ 138 |
| lint (touched files) | ✅ clean |
| /code-quality | ✅ PASS |

> Note: intermediate "4 failed / 93 failed" observations during review were test-orchestration
> artifacts (concurrent runs against one PG + a `npx vitest run` that used the wrong config + a
> mid-session pgvector container restart on the wrong host port). Re-run canonically (one runner at a
> time, correct config, PG healthy on :5433) → all green.

## Coverage of the plan tasks
T1.1 (port+stub) · T1.2 (openai impl) · T2.1 (audio loader) · T2.2 (MIME/modality) · T3.1 (real-PG
e2e) · T3.2 (upload contract + CHANGELOG) — all implemented, each with a passing test. ADRs D1–D6
reflected in code. Coverage Matrix 100%. Zero new runtime deps. CHANGELOG updated (Rule 6).

## Wiring triad (final)
- **Caller:** a real `audio/*` multipart upload reaches `createAudioLoader` via `fileToText`
  (`MIME_TO_LOADER`); modality `'audio'` rides the proven M0 wiring to `chunks.content_type`.
- **Integration test:** real-PG audio ingest → `content_type='audio'` → modality filter + answer.
- **Observability:** `content_type='audio'` surfaced on every `ScoredChunk`.

## Handoff decision
**READY_TO_MERGE** — no BLOCKER; both HIGH fixed + tested; MEDIUMs closed (the one kept field is
DoD-mandated forward-compat); full suites green against real Postgres via the canonical runners.
