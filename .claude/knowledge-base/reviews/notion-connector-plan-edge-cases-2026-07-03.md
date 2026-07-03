# Edge Case Review — notion-connector (implementation plan) + deps-audit

Date: 2026-07-03
Plan analyzed: .claude/knowledge-base/plans/notion-connector-plan.md
Tasks analyzed: 6 (T1.1, T1.2, T2.1, T2.2, T3.1, T3.2)
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

## deps-audit

**Zero new runtime dependencies** (raw `fetch` for Notion's 3-endpoint read surface, per blueprint D2 — `@notionhq/client` rejected as heavier). deps-audit verdict: **PASS** (nothing to scan; the M12 framework deps are already audited).

## MUST FIX

(none — Coverage 8/8; ADRs D1/D2/D3 carry rejected alternatives; the reuse-vs-new-code map + the diff-scoped reuse-proof assertion (T3.1) are the framework-generalization gate; failure scenarios cover Notion API + Postgres.)

## SHOULD TEST

### EC-1: the framework-reuse proof (T3.1) must be an ENFORCED assertion, not a manual eyeball
- **Affected task:** T3.1
- **Family:** Verification
- **Scenario:** the milestone's thesis is "adding Notion needs no vault/sync-core/resolveIngest edit". If the reuse-proof is a manual `git diff --stat` glance, a silent edit to `oauth-token-service.ts` or `resolve-ingest.ts` could slip through and the generalization claim would be false.
- **Suggested test (fold into T3.1):** a review-time assertion that lists the changed files in the M13 slice and FAILS if `credential-vault.ts`, `oauth-token-service.ts`, or `resolve-ingest.ts` appear (only the sync factory + new Notion files + the connect route + worker wiring are allowed). Cross-validation reviewer verifies this at /review.

## DOCUMENT

### EC-2: Notion's `last_edited_time` watermark can miss a mid-run edit (no changes API)
- **Accepted risk:** T1.2 — Notion lacks Drive's `changes` change-log; the watermark cursor is inherently weaker. The plan mitigates with a window overlap (`watermark - epsilon`) so a page edited during the run is caught next sync; M11 re-ingest makes a re-scanned unchanged page a no-op, so the overlap is cheap. Documented as the accepted Notion-vs-Drive incremental trade-off (blueprint EC-1).

### EC-3: text-only extraction drops non-text blocks (image/file/embed)
- **Accepted risk:** T1.2 — the v1 NotionConnector flattens only `rich_text[].text.content` (mirroring the llama-index reader); image/file/embed blocks are skipped with a logged reason. Media-block extraction is a follow-up. Documented (blueprint EC-2).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.2 | 2 | 0 | 0 | 2 (EC-2, EC-3) |
| T3.1 | 1 | 0 | 1 (EC-1) | 0 |

**Verdict:** PLAN OK — 0 MUST-FIX; deps-audit PASS (zero new deps). The SHOULD-TEST (enforced reuse-proof) is folded into T3.1 + the /review cross-validation; the 2 DOCUMENT notes (watermark trade-off, text-only extraction) are blueprint nuances. Proceeds to `/implement`.
