---
slug: ingest-tiers
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
---

# Discovery Plan — Fast vs Hi-res ingest tiers (ROADMAP-v2 M4)

## Context

ROADMAP-v2 **M4** (final milestone) exposes a per-document `ingest_mode` (`fast | hi_res`,
default `fast`) mirroring Ragie's Fast (text-optimized) vs Hi-res (text + tables + images) tiers.
`fast` runs the light text-only extraction (M8 path); `hi_res` runs the M3 table/image extraction.
Callers trade latency/cost for depth explicitly. **Zero new runtime dependencies** — it is a
routing flag over the already-shipped M1–M3 paths.

Baseline (verified 2026-07-10):
- `packages/core/src/contract/document/mode.ts` — `TextualModeSchema = z.enum(['hi_res','fast','agentic_ocr'])` already exists (forward-compat, "MVP only delivers fast").
- `packages/api/src/server/handlers/documents.ts:77` — `ALLOWED_MODES = new Set(['fast'])` → **`hi_res` is rejected with 422 today**. Mode is parsed on raw/url but never routed nor persisted.
- The multipart file-upload path (`parseMultipartUpload`) ignores mode entirely — office/pdf **always** run M3 hi-res extraction (`isHiResMime` → `fileToChunks`), regardless of any mode.
- `documents.routes.ts` (OpenAPI) + the SDK already declare `mode` on raw/url; multipart + PUT do not.
- No ingest metering exists (analytics is query-only).

## Objective

Produce a blueprint that answers HOW to (a) model the fast/hi_res tier (what each does, the
default, and whether it applies to AV), (b) thread `ingest_mode` through every ingest surface +
the async worker, and (c) make the tier measurable — all reusing the M1–M3 paths with **zero new
deps**. Success = every research question answered with a real citation; ≥ 2 independent references
for the tier model; a clear decision on the AV-orthogonality question.

## In scope

- `knowledge-base/references/r2r/py/core/**` (ingestion_mode enum + get_default mapping).
- `knowledge-base/references/llama-index/**` (strategy param threading).
- `knowledge-base/competitive/ragie-analysis-2026-07-03.md` (the north-star tier model).
- theo-rag's existing mode contract + ingest surfaces (baseline probe).

## Out of scope

- A full `ingest_events` analytics table + billing pipeline (evaluate a lean per-document mode
  persistence first; heavy metering is a potential followup, not assumed).
- `agentic_ocr` mode (schema-aware, remains rejected — YAGNI; only fast/hi_res ship).
- Re-architecting AV (M1/M2) — the mode must not regress them.

## ADRs (how to investigate)

### D1 — Prior art first, three sources
Confirm the tier model against r2r (`ingestion_mode` enum + `get_default`), llama-index (strategy
kwarg), and Ragie (Fast vs Hi-res). Do NOT invent a parallel mode taxonomy — reuse the existing
`TextualModeSchema`.

### D2 — Resolve the AV-orthogonality question explicitly
The DoD says "hi_res = M3 (+M1/M2 for AV)". The prior art (r2r audio_parser, Ragie) says the
fast/hi_res tier applies to DOCUMENTS only and AV transcription is orthogonal. The blueprint MUST
declare which model theo-rag adopts (with an ADR), because it determines whether `fast` disables
audio/video content.

### D3 — Lean metering
Investigate whether "measurable tier" needs a new analytics table or is satisfied by persisting
the resolved mode on the document (queryable + the integration-test chunk-count/latency delta).

## Research questions

Corner mapping (each Q → exactly one of tests/deps/tools/techniques):

| Qid | Focus | Corner | Method |
|---|---|---|---|
| Q1 | How prior art tests a per-mode parse deterministically | tests | Read r2r/llama-index parser tests |
| Q2 | Zero-new-dep confirmation (reuse mode schema + M1–M3) | deps | Read theo-rag mode contract + M3 loaders |
| Q3 | Where/how mode threads through ingest surfaces + worker | tools | Read theo-rag handlers + worker + connector-sync |
| Q4 | The tier model: what fast vs hi_res each does + default | techniques | Read r2r get_default + Ragie analysis |
| Q5 | AV orthogonality: does the tier disable audio/video? | techniques | Read r2r audio_parser + Ragie audio/video sections |

### Coverage Corner 1 — Integration Tests

**Q1 (tests):** How do the references test the per-mode parse path deterministically, and what is
the shape of a "same document, two modes → different chunk output" assertion theo-rag can mirror?
- Method: Read r2r/llama-index parser tests + the M3 e2e precedent (`hi-res-extraction.integration.test.ts`).

### Coverage Corner 2 — Dependencies

**Q2 (deps):** Can the tier be delivered with **zero new deps** by reusing the existing
`TextualModeSchema` + the M1–M3 loaders (fast = `fileToText` text-only; hi_res = `fileToChunks`)?
- Method: Read `mode.ts`, `file-to-text.ts` (`fileToText`/`fileToChunks`/`isHiResMime`).

### Coverage Corner 3 — Tools

**Q3 (tools):** What is the complete set of ingest surfaces + the exact points where `ingest_mode`
must be parsed, validated, persisted (metadata), and read by the worker to route light vs heavy?
- Method: Read `documents.ts` (raw/url/multipart), `connector-sync.ts`, `worker-stage-executor.ts`, `documents.routes.ts`, the SDK.

### Coverage Corner 4 — Techniques

**Q4 (techniques):** What does each tier DO (fast = text-only fast; hi_res = tables+images), what
is the default, and how is the mode → behavior mapping structured (r2r `get_default` pattern)?
- Method: Read `r2r/py/core/base/providers/ingestion.py` `get_default`; Ragie analysis lines 22-24.

**Q5 (techniques):** Does the fast/hi_res tier apply to audio/video, or is AV transcription
orthogonal (so `fast` must NOT disable an audio/video ingest)?
- Method: Read `r2r/py/core/parsers/media/audio_parser.py`; Ragie analysis lines 25-26.

## Coverage Matrix

| Question | Corner | Method | Reference path (verified to exist) |
|---|---|---|---|
| Q1 | Integration tests | Read tests | `references/r2r/py/core/parsers/media/pdf_parser.py`, repo `packages/core/tests/integration/retrievers/hi-res-extraction.integration.test.ts` |
| Q2 | Dependencies | Read contract + loaders | `packages/core/src/contract/document/mode.ts`, `packages/api/src/server/ingest/file-to-text.ts` |
| Q3 | Tools | Read surfaces + worker | `packages/api/src/server/handlers/documents.ts`, `packages/api/src/worker-stage-executor.ts`, `packages/api/src/server/connectors/connector-sync.ts` |
| Q4 | Techniques | Read mode→config map | `references/r2r/py/core/base/providers/ingestion.py`, `knowledge-base/competitive/ragie-analysis-2026-07-03.md` |
| Q5 | Techniques | Read AV parsers | `references/r2r/py/core/parsers/media/audio_parser.py`, `knowledge-base/competitive/ragie-analysis-2026-07-03.md` |

All 4 corners have ≥ 1 question; 5 questions total (within budget); ≤ 3 per corner.

## Halt-loop checkpoints (for /discover-execute)

- Q4 must end with the explicit fast/hi_res behavior table + the default.
- Q5 must end with a YES/NO on AV orthogonality (it gates whether `fast` disables AV).
- Every cited reference path must be `Read`-confirmed (no fabricated citation).

## Acceptance Criteria

- Every Q1–Q5 answered with a real `references/...` or repo citation.
- ≥ 2 independent references support the tier model (r2r + Ragie).
- An explicit ADR-ready decision on AV orthogonality.
- Blueprint has all 4 coverage corners populated + ≥ 1 ADR.

## Global Definition of Done

Blueprint scores ≥ SHIPPABLE_WITH_CAVEATS at `/discover-confidence`, zero fabricated citations,
all four coverage corners non-empty.
