# Review: ocr-gap-connectors (#104)

**Date:** 2026-07-12
**Reviewers (spawned agents):** 2 parallel (architecture/fail-soft/DRY, tests/honesty/scope)
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM; 2 INFO (both non-blocking)
**Verdict:** READY_TO_MERGE

## Scope

`git diff 65cf53c..HEAD` (commit 3505116) — extends the #103 image-only-PDF `ocr_gap` signal to the binary connector ingest paths (S3/Box/Dropbox/GitHub/Microsoft365) and clears a stale `ocr_gap` on every JSON re-ingest. `SourceContent` (core) gains an optional `ocr_gap`; a shared `extractConnectorSource` (fileToText + detectPdfOcrGap) computes it once; the 5 binary connectors use it; `connector-sync` threads it into the document metadata; `reingestMetadata` clears a stale flag. `POST /v1/documents/url` is disclosed as out of scope (string-only fetch). Plan: `ocr-gap-connectors-plan.md` (SHIPPABLE_WITH_CAVEATS 70 — capped by the vague-AC heuristic with vague_count=0, an honest false-positive both reviewers confirmed). Code-quality: PASS.

## Findings

Both reviewers independently reached READY_TO_MERGE. All focus areas PASS:

| Area | Result |
|---|---|
| `return await` in the 5 connectors (rejection must stay in the per-source-skip catch) | PASS — all 5 use `return await extractConnectorSource(...)`; the s3 UNPARSEABLE→SourceUnavailableError test still passes |
| Fail-soft ordering (fileToText throw propagates; detection error never fails a sync) | PASS — helper runs fileToText first; detectPdfOcrGap is fail-soft (returns false) |
| DRY (single shared helper, no connector calls fileToText directly) | PASS — `grep -c fileToText` == 0 on all 5; `extractConnectorSource` == 5 |
| Thread correctness (server-authoritative, `=== true` guard, omitted otherwise) | PASS — connector-computed, negative test proves omission |
| stale-flag-clear (raw/url/file) | PASS — helper deletes; `/file` re-detects+re-sets after (fresh verdict wins) |
| DIP (core contract optional field; detector stays in api) | PASS — additive optional field, no boundary violation |
| Test strength + CI-safety (tracked fixtures, no silent no-op) | PASS — real E2E (s3.fetch + full S3 sync → persisted metadata.ocr_gap); fixtures `git`-tracked; readFileSync throws loudly if absent |
| Honesty / scope disclosure | PASS — `POST /url` (Promise<string>) genuinely infeasible; disclosed in plan D3 + Unresolved Questions + Drawbacks + CHANGELOG NOTE; CHANGELOG names exactly the 5 binary connectors (no overclaim) |
| Cross-validation ADRs D1/D2/D3 | PASS — all match the implementation |

## INFO (non-blocking, disclosed)

- **Pre-existing (NOT a #104 regression):** `microsoft365-connector.ts` `fetch()` has no internal try/catch, so a `FileParseError` from a corrupt/scanned M365 file fails the whole M365 sync run rather than a per-source skip (unlike s3/box/dropbox/github). This is M365's existing error-handling design — the pre-#104 `fileToText` call had the same shape. Not introduced by #104; a separate follow-up if the team wants M365 to match the per-source-skip pattern.
- `documents-content.ts` retains an explicit `delete nextMetadata['ocr_gap']` after `reingestMetadata` (which now also deletes it) — redundant-but-harmless (it re-detects + re-sets the fresh verdict after; plan D2 already flags this).

## Real E2E proof

- `s3-connector.test.ts` — the real S3 connector's `fetch()` over the committed `scanned-image-only.pdf` → `SourceContent.ocr_gap === true` (real helper + real detection); text-layer PDF → none.
- `connector-sync.test.ts` — a full S3 **sync** of the scanned PDF (real `createS3Connector` over a fake byte-transport) persists a document whose `metadata.ocr_gap === true` (read back from the in-memory repo); a text source → no flag.

## Gates

- `pnpm -r test` — PASS (core 767, sdk 68, api 1332, mcp 59)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0
- `/code-quality` — PASS

## Handoff decision

READY_TO_MERGE. The connector + stale-clear parts of #104 are complete and proven E2E; `POST /url` (deeper binary-ingest gap) + the M365 per-source-skip note remain tracked in #104. Next: `/release` (queued behind the open M23 PR #102 — one develop→main release PR at a time; ad-hoc, no `milestone_id`, so it skips the ROADMAP checkbox flip).
