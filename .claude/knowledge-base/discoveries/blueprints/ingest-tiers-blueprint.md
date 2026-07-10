---
slug: ingest-tiers
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
source_plan: knowledge-base/discoveries/plans/ingest-tiers-plan.md
---

# Blueprint: Fast vs Hi-res ingest tiers (ROADMAP-v2 M4)

## Context

ROADMAP-v2 **M4** (final milestone) exposes a per-document `ingest_mode` (`fast | hi_res`,
default `fast`): `fast` = light text-only extraction (M8 path), `hi_res` = M3 table/image
extraction. It packages the M1–M3 heavy paths behind a caller-facing knob (Ragie's headline
Fast/Hi-res differentiator). Baseline (verified 2026-07-10):

- `packages/core/src/contract/document/mode.ts` — `TextualModeSchema = z.enum(['hi_res','fast','agentic_ocr'])` **already exists**.
- `packages/api/src/server/handlers/documents.ts:77` — `ALLOWED_MODES = new Set(['fast'])` → `hi_res` **rejected 422 today**; mode is parsed on raw/url but never routed nor persisted; multipart ignores it and office/pdf **always** run M3 hi-res.
- SDK + OpenAPI already declare `mode` on raw/url; multipart + PUT do not.
- No ingest metering (analytics is query-only).

## Objective

Recommend a zero-new-dep design that (a) unlocks `hi_res`, (b) routes `fast`=text-only vs
`hi_res`=M3 across all ingest surfaces + the async worker, (c) resolves the AV-orthogonality
question, and (d) makes the tier measurable — all reusing the existing mode schema + M1–M3 loaders.

## Coverage Corner 1 — Integration Tests

**How to test the tier deterministically:** the M3 e2e precedent
(`packages/core/tests/integration/retrievers/hi-res-extraction.integration.test.ts`) drives the
real pipeline with a fixture Office AST + stub recognize against real pgvector and asserts stored
`content_type` rows. M4 extends exactly this shape: ingest the SAME fixture document twice — once
`fast`, once `hi_res` — and assert the **chunk-count/type delta**: `fast` → text chunks only (no
`content_type='table'`/`'image'`); `hi_res` → text + table + image chunks. r2r's parser tests
(`references/r2r/py/core/parsers/media/pdf_parser.py`) confirm the same "strategy in → typed
elements out" contract. The delta test is the DoD's own measurable-tier proof.

## Coverage Corner 2 — Dependencies

**Zero new deps — confirmed.** The tier reuses:
- `TextualModeSchema` (`packages/core/src/contract/document/mode.ts`) — already defined; only the
  handler's `ALLOWED_MODES` gate must add `'hi_res'`.
- `fileToText` (flatten text-only) vs `fileToChunks` (structured hi-res) — both already exist in
  `packages/api/src/server/ingest/file-to-text.ts` from M3. The mode simply selects between them.
- The M3 replay-loader + worker path (`worker-stage-executor.ts`) — the worker already reads
  `metadata.loaded_chunks`; M4 gates whether `loaded_chunks` is produced (hi_res) or omitted (fast).

No new runtime or dev dependency. `agentic_ocr` stays rejected (YAGNI).

## Coverage Corner 3 — Tools

**The complete threading map** (where `ingest_mode` must be parsed → validated → persisted → read):

| Surface | Parse mode | Persist to `metadata.ingest_mode` | Notes |
|---|---|---|---|
| POST /documents/raw (`documents.ts:416`) | already parses `body.mode` | add | text content — mode is a no-op for output but recorded |
| POST /documents/url (`documents.ts:466`) | already parses | add | text content — no-op for output, recorded |
| POST /documents multipart (`parseMultipartUpload`) | **add** (form field `ingest_mode`) | add | **the routing point**: `hi_res && isHiResMime` → `fileToChunks`; else `fileToText` |
| PUT /raw, /url (`documents-content.ts`) | add | add | mirror the POST paths |
| connector-sync (`connector-sync.ts:207`) | **add** (default `fast`) | add | connectors default to `fast` (cheap path) |
| worker (`worker-stage-executor.ts`) | reads `metadata.loaded_chunks` | — | already gated: `loaded_chunks` present ⇒ replay (hi_res); absent ⇒ txt loader (fast) |

The worker needs **no mode field** — the presence/absence of `loaded_chunks` (produced only in
hi_res) already encodes the tier. `ALLOWED_MODES` (`documents.ts:77`) → add `'hi_res'`. OpenAPI
(`documents.routes.ts`) + SDK already carry `mode` on raw/url; add it to multipart + PUT.

## Coverage Corner 4 — Techniques

**The tier model (r2r `get_default` + Ragie):** a mode maps to a parse behavior. r2r
(`references/r2r/py/core/base/providers/ingestion.py`) `get_default(mode)` returns a config per
mode: `hi-res` → heavy parser, `fast` → light (`skip_document_summary`). Ragie
(`ragie-analysis-2026-07-03.md:23-24`): **Fast** = text-optimized ("up to 20× faster"); **Hi-res**
= "text, images, AND tables from PDF/Word/PowerPoint; unsupported → falls back to Fast". theo-rag's
mapping:

| Mode | Document (office/pdf) | Text formats (txt/md/html/csv) | Default |
|---|---|---|---|
| `fast` | text-only (`fileToText` — the pre-M3 path) | unchanged (already text) | **✓ default** |
| `hi_res` | M3 tables + images (`fileToChunks`) | unchanged | opt-in |

**Fallback (Ragie parity):** `hi_res` on a non-hi-res MIME (txt/csv/image/audio/video) degrades to
the normal path — never an error.

**AV orthogonality (Q5 — RESOLVED):** the fast/hi_res tier applies to **documents only**. r2r's
`AudioParser` (`references/r2r/py/core/parsers/media/audio_parser.py`) has **no** strategy param —
transcription is a single path. Ragie treats audio/video as separate options, not bound to
Fast/Hi-res. **Decision: `fast` does NOT disable audio/video** — an AV upload transcribes/indexes
in both modes (its own `video_mode` param governs AV tracks, orthogonally). This reconciles the
DoD's "hi_res = M3 (+M1/M2 for AV)" with the prior-art consensus: M1/M2 remain available in both
tiers; the tier only gates the DOCUMENT hi-res extraction.

## Cross-cutting Comparison

- **Per-document, not global:** all three references make the tier a per-ingest-call parameter
  (r2r `ingestion_mode` on the route; llama-index `strategy` kwarg per call). theo-rag matches —
  `mode` is a per-request field, persisted per document.
- **Default divergence:** r2r's PDF parser defaults `hi_res`; Ragie's default is undocumented;
  theo-rag's DoD mandates **`fast`** (cheap path default — the safe, low-latency choice, and it
  keeps the pre-M3 behavior as the default so existing office/pdf ingests don't silently get slower).
- **AV consensus:** r2r + Ragie both keep AV orthogonal to the document tier — theo-rag adopts this.
- **theo-rag's edge:** the two extraction functions (`fileToText` / `fileToChunks`) already exist
  from M3, and the worker's `loaded_chunks` gate already encodes the tier — so M4 is almost purely
  a routing + threading change, no new extraction code (Rule 9 / YAGNI win).
- **Metering:** none of the references detail per-tier billing; Ragie's pricing does not
  differentiate. theo-rag can satisfy "measurable" leanly by persisting the resolved
  `ingest_mode` per document — queryable, and the integration test measures the chunk-count delta.

## ADRs

### D1 — `ingest_mode` gates the DOCUMENT hi-res extraction; reuse `fileToText` vs `fileToChunks`
`fast` → `fileToText` (text-only, pre-M3 path); `hi_res` → `fileToChunks` (M3 tables/images). No
new extraction code. **Alternatives rejected:** (a) a new "light office loader" — redundant, the
flatten path already exists; (b) always extract hi-res and filter later — wastes the OCR/table
cost the tier exists to avoid.

### D2 — Default `fast`; unlock `hi_res` (drop `agentic_ocr` from allowed)
`ALLOWED_MODES = {fast, hi_res}`. Default `fast` (DoD mandate + safe/cheap). This flips M3's
current always-hi-res default for office/pdf to opt-in. **Alternatives rejected:** (a) default
`hi_res` (r2r's choice) — contradicts the DoD + makes every office upload pay OCR cost by default;
(b) keep only `fast` — defeats the milestone.

### D3 — AV is orthogonal: the tier does NOT disable audio/video
An audio/video upload transcribes/indexes in BOTH modes; its `video_mode` param governs tracks.
Per r2r/Ragie consensus (Corner 4, Q5). **Alternative rejected:** `fast` disables AV → an audio
upload in fast mode produces nothing (useless), contradicting the prior art.

### D4 — The worker reads no mode; `loaded_chunks` presence IS the tier signal
`fast` omits `metadata.loaded_chunks` (worker → txt loader over flattened text); `hi_res` persists
it (worker → replay loader preserving table/image modality). Also persist `metadata.ingest_mode`
for auditability/metering. **Alternative rejected:** a separate worker mode branch — redundant, the
existing `loaded_chunks` gate already encodes it.

### D5 — Lean metering: persist resolved mode per document (no new analytics table)
Satisfy "measurable tier" by persisting `metadata.ingest_mode` + relying on the existing
`chunk_count` + the integration-test delta. **Alternative rejected:** a full `ingest_events`
table + billing pipeline — YAGNI for this milestone; a documented followup if per-tier billing is
needed.

## Recommendations

1. **Unlock `hi_res`** in `ALLOWED_MODES` (`documents.ts:77`); keep default `fast`.
2. **Route at the multipart upload** (D1): parse a `ingest_mode` form field; `hi_res && isHiResMime(mime)`
   → `fileToChunks` (+ persist `loaded_chunks`); else → `fileToText` (text-only). Persist
   `metadata.ingest_mode` on every surface (raw/url/multipart/PUT/connector-sync, default `fast`).
3. **AV orthogonal** (D3): do not gate audio/video on the tier — leave M1/M2 paths untouched.
4. **SDK + OpenAPI**: add `mode`/`ingest_mode` to the multipart + PUT schemas (raw/url already have it).
5. **Metering (lean, D5)**: persist the resolved mode per document; the integration test proves the
   fast-vs-hi_res chunk-count delta on the same document.
6. **Tests**: extend the M3 e2e — same fixture doc under `fast` (text-only) vs `hi_res`
   (text+table+image), asserting the delta + that default `fast` is unchanged from the pre-M4
   office text path; a contract test that `hi_res` is now accepted (not 422) + `fast` default.

## Key evidence citations

- `references/r2r/py/core/base/providers/ingestion.py` — `get_default(mode)` mode→config mapping.
- `references/r2r/py/core/parsers/media/pdf_parser.py` — `partition_strategy` default hi_res.
- `references/r2r/py/core/parsers/media/audio_parser.py` — audio has NO strategy tier (AV orthogonal).
- `references/llama-index/llama-index-integrations/readers/llama-index-readers-file/llama_index/readers/file/unstructured/base.py` — strategy passed per-call via `unstructured_kwargs`.
- `knowledge-base/competitive/ragie-analysis-2026-07-03.md` — Fast (20× faster, text) vs Hi-res (text+images+tables); AV separate.
- `packages/core/src/contract/document/mode.ts` — existing `TextualModeSchema`.
- `packages/api/src/server/ingest/file-to-text.ts` — `fileToText` / `fileToChunks` / `isHiResMime` (the two tier behaviors).
- `packages/api/src/worker-stage-executor.ts` — `loaded_chunks` gate encodes the tier.
