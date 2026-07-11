# Review: ocr-gap-detection (#103)

**Date:** 2026-07-11
**Reviewers (spawned agents):** 3 parallel (architecture/fail-soft, tests/wiring, cross-validation/honesty) + 2 re-verifications
**Findings:** 0 BLOCKER; 2 HIGH + 2 MEDIUM + LOWs — all fixed
**Verdict:** READY_TO_MERGE

## Scope

#103 diff `399400d..HEAD` (4 commits: ea03a95, 56f4f75, then review-fix cf6ca8c). Detects image-only / scanned PDFs at ingest (chars-per-page heuristic, fail-soft) and surfaces an observable, server-authoritative `metadata.ocr_gap = true` + a structured warn on the direct document-creation paths — so a scanned PDF is never a silent title-only success. Documents the docling-OCR opt-in remediation. Successor to #91 (OCR axis, which #91 explicitly left out). Plan: `ocr-gap-detection-plan.md` (SHIPPABLE 91.6). Code-quality: PASS.

## Findings (all resolved before merge)

| Sev | Summary | Status |
|---|---|---|
| HIGH | `ocr_gap` was spoofable on `POST /raw`, `POST /url`, `PATCH` (caller metadata spread without stripping) — the "server-authoritative" claim was contradicted | **FIXED** cf6ca8c — strip `ocr_gap` on all three paths (fresh copy + delete; PATCH deletes before update); 2 new contract tests prove raw + PATCH strip. Re-verified RESOLVED (reviewer confirmed every write path: multipart/raw/url/PATCH stripped, the 2 JSON re-ingest PUTs accept no caller metadata, PUT /file delete-then-detect) |
| HIGH | the graphrag fixture is **gitignored/untracked** → the real-PDF positive proof silently no-oped in CI (`if(buf===undefined) return` passed green) | **FIXED** cf6ca8c — committed two real tracked fixtures at `packages/api/tests/fixtures/` (`scanned-image-only.pdf` 32 chars/page → flagged; `text-layer.pdf` 377 chars/page → clean); removed the no-op skip. Re-verified RESOLVED — `git check-ignore` exit 1 (tracked), all 8 tests execute + assert in CI with real extraction |
| MEDIUM | no executed real text-layer PDF negative → false-positive risk unproven | **FIXED** cf6ca8c — `text-layer.pdf` committed + a negative test asserts `ocr_gap` absent through real extraction |
| MEDIUM | `POST /v1/documents/url` (worker-deferred extraction) + connectors are uncovered ingest paths, not disclosed sharply | **FIXED** cf6ca8c — plan Unresolved Questions discloses both; follow-up issue **#104** filed |
| LOW | stale "100" threshold comments (default is 300) | **FIXED** cf6ca8c |
| LOW | re-ingest stale-flag-clear behavior unverified | **FIXED** cf6ca8c — a test seeds `ocr_gap:true` then re-ingests text and asserts the flag clears |

## Correctness (the critical pieces) — PASS

- **DIP boundary:** `pdfPageCount` lives in core (unpdf is a core-only dep), exported via `@usetheo/rag/loaders`; `detectPdfOcrGap` (api) composes it — no core→api import, handlers construct nothing (verified).
- **Fail-soft (D2):** a page-count parse error → `false`, ingest proceeds; a scanned PDF (non-empty title) is persisted + flagged, never lost. Divide-by-zero guarded (pageCount 0 → false).
- **Server-authoritative:** `ocr_gap` cannot be set by a caller on any write path (proven).
- **Heuristic (D1):** 300 chars/page — empirically calibrated (real image-only ≈32–137 chars/page vs text PDFs >1000/page), env-overridable; false positives are additive/non-fatal.

## Gates

- `pnpm -r test` — PASS (core 759, sdk 68, api 1323, mcp 59)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0
- `/code-quality` — PASS
- Real-PDF proof: `documents-ocr-gap.contract.test.ts` (8 tests) — image-only positive + text-layer negative + re-ingest positive + stale-clear + raw/PATCH spoof-strip, all over committed tracked fixtures (runs in CI)

## Handoff decision

READY_TO_MERGE. Follow-up #104 tracks the `POST /url` + connector detection wiring and the JSON-re-ingest stale-flag-clear completeness nit. Next: `/release` (ad-hoc — this is issue-driven work with no `milestone_id`, so the release skips the ROADMAP checkbox flip with a WARN).
