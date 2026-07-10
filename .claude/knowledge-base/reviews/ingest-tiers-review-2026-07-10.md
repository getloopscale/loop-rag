# Review: ingest-tiers (ROADMAP-v2 M4 — fast vs hi_res ingest tiers)

**Date:** 2026-07-10
**Reviewers (spawned agents):** 5 — architecture, tests, wiring, cross-validation, domain-data-pipeline
**Findings:** 16 (BLOCKER: 0, HIGH: 3, MEDIUM: 4, LOW: 5, INFO: 4)
**Verdict:** READY_TO_MERGE (after remediation commit `<this slice>`)

## Summary

M4 (the final ROADMAP-v2 milestone) exposes a per-document `ingest_mode` (`fast` | `hi_res`,
default `fast`): `fast` = light text-only extraction (skip OCR); `hi_res` = M3 tables/images.
Reuses the existing `TextualModeSchema` + M3's `fileToText`/`fileToChunks` + a loader `textOnly`
flag — zero new extraction code, zero new deps. 4 phases: loader textOnly → multipart routing →
all surfaces + SDK + OpenAPI → real-PG e2e.

The 5-agent pass returned **1 READY_TO_MERGE** (cross-validation) and **4 NEEDS_FIXES/with-findings**
(architecture: 1 MEDIUM; tests: 2 HIGH; wiring: 1 HIGH; domain: 1 HIGH-security + 1 MEDIUM),
consolidating to **NEEDS_FIXES**. All HIGH + the load-bearing MEDIUMs were remediated; re-verification
returns **READY_TO_MERGE**.

## HIGH (remediated)

### F1 — Metadata-smuggling: caller-supplied `loaded_chunks` trusted by the replay loader
- Severity: HIGH (security) · Found by: domain-data-pipeline (M4-DOM-01)
- Evidence: `parseMultipartUpload` parsed the caller `metadata` JSON and only conditionally set
  `loaded_chunks` (hi_res). In `fast` mode a caller could pass
  `metadata:{loaded_chunks:"[{...contentType:'table'...}]"}` → survived → the worker's replay
  loader trusted it verbatim (forged chunk text + attacker-chosen `content_type`). Pre-existing
  since M3, **widened by M4's fast-default** for office/pdf.
- Remediation: strip `loaded_chunks`/`ingest_mode` from caller metadata at the boundary BEFORE
  setting server values; add both to `RESERVED_METADATA_KEYS` so the schema-validated raw/url
  paths reject them (defense in depth). Tests: multipart strip test + reserved-key rejection test.
- Status: RESOLVED

### F2 — Cross-surface inconsistency: `mode` vs `ingest_mode`, two validators, two error tokens
- Severity: HIGH · Found by: wiring (F-1) + architecture (M4-ARCH-01) + domain (M4-DOM-03)
- Evidence: raw/url used `body.mode` + `ALLOWED_MODES.has` + `422 mode_not_supported`; multipart/PUT
  used `resolveIngestMode(body['ingest_mode'])` + `422 invalid_ingest_mode`. A caller passing
  `ingest_mode` to raw/url had it **silently ignored** (fell into callerMetadata, tier defaulted fast).
- Remediation: raw/url now route through the shared `resolveIngestMode` (unified `422
  invalid_ingest_mode`); multipart accepts BOTH `ingest_mode` and `mode`. Contract tests updated.
- Status: RESOLVED

### F3 — Untested production wiring: PUT /file mode gate + HTTP hi_res routing only fake/degrade-tested
- Severity: HIGH · Found by: tests (M4-TQ-01/02) + cross-validation (XV-3)
- Evidence: the PUT /file mode gate (a new branch) shipped with no test; the e2e proved the delta at
  the LOADER level only; the sole HTTP hi_res test used `text/plain` (degrade path), never proving
  `hi_res`→`fileToChunks` structured routing.
- Remediation: added an HTTP contract test posting the REAL `sample.docx` with `ingest_mode=hi_res`
  → asserts `metadata.loaded_chunks` persisted (structured routing reached) + a fast-docx text-only
  test + the PUT /file invalid-mode test.
- Status: RESOLVED

## MEDIUM

### F4 — Default flip to `fast` is a behavior change (documented) — RESOLVED
Remediation: CHANGELOG `### Changed` explicitly documents that office/pdf uploads now default to
text-only and callers wanting M3 behavior must pass `ingest_mode=hi_res`; connectors ingest `fast`.

### F5 — PUT /file OpenAPI omitted `ingest_mode` — RESOLVED
Added `ingest_mode: oz.string().optional()` to the PUT /file multipart schema (parity with POST).

### F6 — Lean metering does not "extend M5 analytics" (DoD literal) — followup filed
The tier is measurable (persisted `metadata.ingest_mode` + the e2e delta), per ADR D5 (accepted).
The DoD's literal "extends M5 analytics" is a scoped under-delivery — filed as **followup #86**.

### F7 — Connector default-fast + reingest-mode-change untested — PARTIALLY addressed
The PUT /file invalid-mode test covers the re-ingest gate; connector default-fast is a persisted
literal (`ingest_mode:'fast'`) — low-risk, covered by composition (resolveIngest path tested).

## LOW (documented / accepted)

- F8 — `IngestMode` type still lists `agentic_ocr` (schema-aware, rejected — ADR D2, INFO).
- F9 — two 422 error bodies historically differed → unified in F2.
- F10 — `documents.ts` 812 LoC (pre-existing #83; M4 delta ~23 lines + a named helper).
- F11 — the e2e proves loader-level delta; HTTP routing now covered by the F3 contract test.
- F12 — field-name (`mode` JSON vs `ingest_mode` multipart) is transport-appropriate + both accepted.

## Re-verification (post-remediation, evidence)

| Gate | Result |
|---|---|
| `pnpm run typecheck` (workspace) | PASS — 4/4 |
| core lint / api lint | clean / 0 errors (3 pre-existing warnings) |
| core unit | 642 passed |
| core integration (PG :5433) | 293 passed, 8 skipped |
| api contract | 1168 passed, 3 todo |
| api integration (PG :5433) | 138 passed |
| sdk / mcp | 56 / 53 passed |
| `/code-quality ingest-tiers` | PASS (score_cap 100, zero hard caps) |
| `/deps-audit` | PASS — zero new deps |

## Cross-validation summary

All 5 ROADMAP M4 DoD bullets satisfied: `ingest_mode` on all surfaces + SDK + OpenAPI ✓; fast=text-only
(unchanged latency, OCR skipped) + hi_res=M3, no cross-regression ✓; metering (lean, persisted +
followup #86 for M5-sink) ✓; real-PG fast-vs-hi_res delta ✓; CHANGELOG ✓. **AV orthogonality** (D3)
verified: the audio/video loader factories are 0-arg and drop the `textOnly` flag — AV ingest is
genuinely unaffected by the tier, honestly reconciling the DoD's "(+M1/M2 for AV)". Zero new deps
(empty manifest diff).

## Spawned agents (audit trail)
- architecture — MEDIUM (F2 consistency) → resolved
- tests — NEEDS_FIXES (F3 PUT/file + HTTP routing) → resolved
- wiring — NEEDS_FIXES (F2 divergence) → resolved
- cross-validation — READY_TO_MERGE (F6 metering, XV-2/3) → resolved/filed
- domain-data-pipeline — NEEDS_FIXES (F1 security-HIGH, F4 flip) → resolved

## Handoff decision

**READY_TO_MERGE.** All HIGH (security metadata-smuggle, cross-surface consistency, untested wiring) +
the load-bearing MEDIUMs resolved; full canonical regression green; `/code-quality` PASS; zero new deps.
One followup (#86 — emit ingest_mode into the M5 analytics sink) and documented LOW items remain — none
block merge. M4 is the final ROADMAP-v2 milestone.
