# ROADMAP v2 — Multimodal Ingestion

> Strategic roadmap for making `@usetheo/rag` a **multimodal** RAG primitive: ingest and
> retrieve **audio, video, tables, and images** as first-class content — not just text.
> Grounded in the competitive analysis `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`
> (hands-on Ragie teardown) and the current ingest architecture (Baseline Context below).
> Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release
> pass per milestone).
>
> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is
> `## M<N> — [ ] <name>` with Objective + Definition of Done + Dependencies. The implementing
> plan carries `milestone_id: M<N>` in its frontmatter; `cycle-release` flips `[ ] → [x]`
> post-merge and writes `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.

> **Progress (2026-07-10): ROADMAP-v2 COMPLETE — all of M0–M4 delivered and READY_TO_MERGE on
> `develop`** (multimodal chunk-typing, audio, video, hi-res tables/images, and the Fast vs Hi-res
> ingest-tier knob). The multimodal-ingestion gap identified in the Ragie teardown is closed:
> theo-rag now ingests and modality-tags audio, video, tables, and images, with a caller-facing
> `ingest_mode` (`fast`/`hi_res`) speed/quality tradeoff. Next: cut a release, or declare a v3
> roadmap for the next competitive frontier.

## Why v2, why now

ROADMAP v1 (M0–M18) is **fully delivered**: the Corrective + Self-Reflective RAG answer-quality
core (Self-RAG, CRAG, web-fallback), the retrieval/ingest robustness packs, and the 7-connector
catalogue (Drive, Notion, MS365, S3, web-crawler, Slack, Atlassian). The hands-on Ragie teardown
(2026-07-03) named the remaining competitive delta honestly: with connectors largely closed, the
**single biggest gap is multimodal** — Ragie transcribes audio, indexes video (visual + audio),
and does Hi-res table/image extraction; theo-rag does **none** of these. Multimodal is Ragie's
headline differentiator #3 that we have zero of.

theo-rag stays **ahead** where it already leads — answer quality (Self-RAG/CRAG/web-fallback) and
edge-enforced Model-B isolation (CWE-441), things Ragie does not advertise. v2 does not trade that
lead away; it closes the ingestion-surface gap while keeping the "measurable single-call RAG
primitive" positioning ([[project-rag-primitive-not-orchestrator]]): multimodal-as-a-primitive,
not an orchestration platform.

## Vision

A user ingests a **podcast episode**, a **recorded meeting**, a **table-heavy financial PDF**, and
a **slide deck with diagrams** — and retrieval returns grounded chunks correctly typed as `audio`,
`video`, `table`, and `image`, filterable by modality, answerable with the same Self-RAG/CRAG
quality layer the text corpus already enjoys. Every modality flows through the **same** unified
pipeline (loader → chunk → embed → store) behind a new DIP port or loader — **no parallel
pipeline, no graph framework** (Unbreakable Rule 9), reusing the seams v1 already left in place.

## North-star metric

A **modality-tagged retrieval recall** score on a fixed mixed-media question set (audio + video +
table-rich PDF + image), measured against real Postgres, demonstrating that (a) each modality is
ingested and correctly `content_type`-tagged end-to-end, and (b) modality-filtered retrieval
returns the right chunks — at a documented, opt-in ingest latency/cost per tier. Extends v1's
groundedness-harness discipline (Unbreakable Rule 1 — 95% confidence) to modality.

## Baseline Context — the seams v1 already left (verified file:line)

Multimodal is an **extension of existing seams**, not greenfield. Anchors:

| Seam | Location | State today |
|---|---|---|
| `content_type` response field | `packages/core/src/contract/chunk/scored-chunk.ts:27` (`z.string().default('text')`) | forward-compatible; comment already names `audio/image/table/video` |
| content-type resolver | `packages/core/src/domain/retrievers/_internal/content-type.ts:7-13` | reads `metadata.content_type`, defaults `text` |
| video/audio mode scaffold | `packages/core/src/domain/…/mode.ts:11,17` (`VideoModeSchema`, `audio: z.boolean()`) | schema exists, no impl |
| Loader port (DIP) | `packages/core/src/domain/loaders/types.ts:37-39` | `load(input): AsyncIterable<LoadedChunk>` — the extension point for new modalities |
| MIME → loader registry | `packages/api/src/server/ingest/file-to-text.ts:33-45` | 12 MIME types; a new loader registers by MIME |
| OCR (image → text) | `packages/core/src/domain/loaders/ocr-loader.ts` (`tesseract.js`) | PNG/JPEG already extract text |
| provider-selection pattern | `packages/api/src/server/providers/{embedder,llm-provider}-selection.ts` | the M7 pattern a `TranscriptionProvider` copies |
| unified worker pipeline | `packages/api/src/worker.ts:267-294`, `worker-stage-executor.ts:110-215` | parse → chunk → embed → store; connectors converge here |
| chunk media-hook | `packages/core/src/domain/chunkers/types.ts:34-56` (`ChunkedFragmentMeta`) | forward-compatible meta; a modality chunk reuses it |

Gaps to fill: no audio/video transcription impl; `chunks.content_type` is metadata-only (not a
column); no dedicated table extraction; no Fast/Hi-res tiers.

## Prior Art & Related Work

- Competitive teardown: `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md` (§2 ingest tiers, §3 `chunk_content_type`).
- Reference projects under `.claude/knowledge-base/references/`: `unstructured` (Hi-res partition/table extraction), `llama-index` (multimodal node types, audio readers).
- v1 provenance: M7 multi-provider (the port pattern), M8 doc-formats (loaders + OCR), M10 retrieval-parity (`content_type` field seeded).

## Sequencing rationale

Lowest-risk / highest-ROI first; each milestone independently shippable, keyed by MIME type or a
per-document ingest flag so it never regresses the text corpus. Typing foundation first (every
modality needs it), then audio (cheapest, highest-demand — Whisper is BYOK, the seam exists), then
video (reuses audio), then Hi-res tables/images, then the Fast/Hi-res tier control that only makes
sense once a heavy path exists.

```
M0 (content-type foundation) ──▶ M1 (audio) ──▶ M2 (video, reuses audio)
       │                            │
       └──▶ M3 (Hi-res tables/images) ──▶ M4 (Fast vs Hi-res tiers)
```

---

## M0 — [x] Multimodal chunk-typing foundation — `content_type` end-to-end

**Objective:** Make every chunk carry its media type (`text|audio|image|table|video`) end-to-end so
retrieval responses and metadata filters are modality-aware. Persist `content_type` at chunk
construction (populate `metadata.content_type`, and add the `chunks.content_type` column so it is
queryable/filterable, not only echoed), and prove the existing OCR image path populates
`content_type='image'` as the first non-`text` modality. **Zero new runtime dependencies.**

**Why first:** every subsequent modality (audio/video/table) needs a correct, queryable typing
primitive; today `content_type` is a response-only default-`text` string with no persistence or
filter. This is the enabling milestone — small, no new deps, proves the seam on the image path we
already own.

**Definition of Done:**
- [x] `chunks.content_type` column added (migration) with `text` default + backfill; `metadata.content_type` written at chunk construction (`insert-chunks-embeddings.ts`).
- [x] Retrieval response `content_type` sourced from the persisted value (not the string default), via the existing resolver (`content-type.ts`).
- [x] Metadata-filter parity extended so `content_type` is a filterable field (`$eq`/`$in`) reusing the M4 filter engine.
- [x] OCR image loader tags its chunks `content_type='image'` (first non-text proof).
- [x] Integration test against real Postgres: ingest a PNG → chunks stored `content_type='image'` → modality-filtered retrieval returns them; a text doc stays `text`.
- [x] `pnpm -r test` + typecheck + lint green; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** none (extends M4 filter engine + M10 `content_type` field).
**milestone_id (for the plan):** `M0`

---

## M1 — [x] Audio transcription — `TranscriptionProvider` port + audio loader

**Objective:** Ingest audio files (mp3/wav/m4a/…) by transcribing spoken content to text, then
flowing the transcript through the existing chunk→embed→store pipeline with
`content_type='audio'`. Introduce a `TranscriptionProvider` port (DIP, stubbable) with a BYOK
Whisper-class impl (OpenAI `whisper-1` / `gpt-4o-transcribe` via the existing provider env
pattern), registered by audio MIME types in `MIME_TO_LOADER`.

**Why second:** highest-demand, lowest-risk multimodal (Ragie's headline audio feature). Reuses the
M7 provider-selection pattern verbatim, the M0 typing foundation, and the `audio` mode scaffold
already in `mode.ts`. One new port + one new loader; no pipeline change.

**Definition of Done:**
- [x] `TranscriptionProvider` port in `@usetheo/rag` (domain): `transcribe(audio: Buffer, opts?): Promise<{ text; segments? }>`; stub impl for tests; OpenAI Whisper-class impl behind `THEORAG_TRANSCRIPTION_PROVIDER` (mirrors `selectEmbedder`).
- [x] `audio-loader` registered in `MIME_TO_LOADER` for audio MIME types; emits `LoadedChunk`s with `meta.content_type='audio'` (+ segment timestamps in meta when the provider returns them).
- [x] Transcript flows through the unchanged parse→chunk→embed→store path; chunks stored `content_type='audio'`.
- [x] Async lifecycle + cost: transcription is a bounded, cancellable stage; failure is a typed error (never a 500), respecting the #74 state-machine + fail-fast discipline.
- [x] Unit tests with a **stub transcription provider** (deterministic, no real API); real-provider path gated behind env like other integration tests.
- [x] Integration test (real PG): ingest a short audio clip → transcript chunks stored `content_type='audio'` → retrieval returns them; modality filter `content_type='audio'` works.
- [x] `self_check`/`corrective` (v1 answer-quality) work over audio-sourced chunks (no regression).
- [x] SDK + OpenAPI updated (audio MIME accepted on ingest); CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (typing foundation).
**milestone_id (for the plan):** `M1`

---

## M2 — [x] Video indexing — visual + audio (reuses M1 transcription)

**Objective:** Ingest video files with a caller-selectable mode (`audio_only | video_only |
audio_video`, the existing `VideoModeSchema`): audio track → M1 transcription; visual track →
sampled key-frames → existing OCR / caption → text. Chunks stored `content_type='video'` (with a
sub-hint in meta for audio-vs-visual origin). **Reuses M1 + the OCR path; the only new dependency
is frame extraction** (evaluate `ffmpeg`-class; challenge at deps-audit per Rule 9).

**Why third:** directly reuses M1's transcription for the audio track and M0/OCR for frames; the
`VideoModeSchema` already exists. It is the composition of two solved sub-problems, not a new one.

**Definition of Done:**
- [x] `video-loader` registered for video MIME types; honors `VideoModeSchema` mode.
- [x] Audio-track path delegates to the M1 `TranscriptionProvider`; visual path samples frames → OCR/caption → text (bounded frame budget; documented).
- [x] Chunks stored `content_type='video'` with `meta` distinguishing audio-derived vs frame-derived; segment/timestamp preserved when available.
- [x] Frame-extraction dependency evaluated at `/deps-audit` (CVE + Rule-9 justification vs hand-rolling); bounded resource use (no unbounded frame explosion).
- [x] Unit tests with stubbed transcription + a fake frame sampler (deterministic); integration test (real PG) on a short clip per mode.
- [x] SDK + OpenAPI updated; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M1 (audio transcription), M0 (typing).
**milestone_id (for the plan):** `M2`

---

## M3 — [x] Hi-res extraction — tables + embedded images from PDF/Word/PPT

**Objective:** Extract **tables** (`content_type='table'`, structure-preserving — not the current
best-effort CSV-as-text) and **embedded images** (OCR'd, `content_type='image'`) from PDF/Word/PPT
documents, beyond today's plain-text `officeparser`/`unpdf` extraction. Tables retrievable as
typed table chunks; embedded diagrams/screenshots become searchable via the existing OCR path.

**Why fourth:** independent of audio/video (parallelizable after M0), but heavier — it needs a
structure-aware extractor. Closes Ragie's "Hi-res extracts text, images, AND tables" claim.

**Definition of Done:**
- [x] Table extraction from PDF/Office → structured table chunks `content_type='table'` (preserve row/col structure in `meta`); evaluate `unstructured`-class Hi-res partitioning (reference project already cloned) vs a lighter lib at `/deps-audit`.
- [x] Embedded-image extraction from PDF/Office → existing OCR loader → `content_type='image'` chunks.
- [x] Text extraction unchanged/regression-free for docs with no tables/images (the M8 path still works).
- [x] Integration test (real PG): a table-heavy PDF → table chunks queryable by `content_type='table'`; a slide with a diagram → image chunk.
- [x] Dependency evaluated at `/deps-audit` (Rule 9 + CVE); CHANGELOG; `/review` = READY_TO_MERGE.

**Delivered 2026-07-10** (READY_TO_MERGE on `develop`) — plan `hi-res-extraction`, review
`.claude/knowledge-base/reviews/hi-res-extraction-review-2026-07-10.md`. Honest deviations:
(1) **PDF tables deferred** (ADR D5) — Office (DOCX/PPTX/XLSX) tables ship; no reference extracts
PDF tables without a heavy hi-res/VLM model, so the table e2e uses Office and PDF ships text +
images only (followup, not a silent gap). (2) The planned `unstructured` reference was **not
cloned**; discovery used `llama-index`/`r2r`/`anythingllm` + the installed `officeparser@7` AST →
**zero new deps**. Followup test-debt: #84 (real PDF-image fixture), #85 (BMP decodability).

**Dependencies:** M0 (typing).
**milestone_id (for the plan):** `M3`

---

## M4 — [x] Fast vs Hi-res ingest tiers — expose the speed/quality tradeoff

**Objective:** Expose a per-document `ingest_mode` (`fast | hi_res`, default `fast`) on ingest
(mirroring Ragie's Fast=text-optimized vs Hi-res=text+tables+images). `fast` runs the light
text-only extraction (M8 path); `hi_res` runs the M3 table/image extraction (and, for
audio/video, the full transcription/frame path). Callers trade latency/cost for extraction depth
explicitly. **Zero new runtime dependencies** — it is a routing flag over the M1–M3 paths.

**Why last:** the tier control only has meaning once a heavy path (M3, and M1/M2) exists to tier
against. It is the caller-facing knob that packages the whole multimodal capability.

**Definition of Done:**
- [x] `ingest_mode` (`fast|hi_res`, default `fast`) accepted on all ingest surfaces (raw, url, file, connectors) + SDK + OpenAPI; resolved into the pipeline (routes to light vs heavy extraction).
- [x] `fast` path = M8 text-only (unchanged latency); `hi_res` = M3 (+ M1/M2 for AV) — both proven not to regress each other.
- [x] Metering/analytics distinguish tiers (extends M5 analytics) so the latency/cost tradeoff is measurable (north-star input).
- [x] Integration test (real PG): same document under `fast` vs `hi_res` → documented chunk-count/latency delta; default `fast` unchanged.
- [x] CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M3 (Hi-res path), M1 (audio), M2 (video).
**milestone_id (for the plan):** `M4`

---

## Drawbacks & Risks

| Risk | Severity | Mitigation |
|---|---|---|
| New heavy runtime deps (frame extraction, Hi-res partitioner) enlarge the surface + CVE exposure | MEDIUM | Each new dep goes through `/deps-audit` with a Rule-9 justification; prefer optionalDependencies (as M8 loaders already are) so text-only installs stay lean. |
| Transcription/frame cost + latency can balloon ingest time | MEDIUM | Bounded, cancellable stages (reuse #74 fail-fast); `ingest_mode=fast` default keeps the cheap path default; per-tier metering surfaces cost. |
| `chunks.content_type` migration on a live corpus | MEDIUM | Additive column + backfill-to-`text`; no destructive change; migration tested against real PG before release. |
| Multimodal chunks could dilute text retrieval quality | LOW | Modality filter + the v1 Self-RAG/CRAG layer already gate relevance; north-star recall harness catches regressions. |

## Unresolved Questions

- ~~Transcription provider default: OpenAI `whisper-1` vs `gpt-4o-transcribe` (cost/quality)~~ — **resolved at M1**: `whisper-1`-class via the `TranscriptionProvider` port (env-swappable).
- ~~Table representation for embedding: linearized markdown table vs per-cell vs image-of-table~~ — **resolved at M3**: linearized **markdown** in `text` + structured row/col in `meta.table` (llama-index pattern, ADR D2).
- ~~Whether video visual indexing should use frame-OCR only, or add a vision-caption model~~ — **resolved at M2**: frame-**OCR** only (reuse the M0 OCR loader; vision-caption deferred, YAGNI).
