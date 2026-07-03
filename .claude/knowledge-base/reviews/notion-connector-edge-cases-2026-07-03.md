# Discover Edge Case Review — notion-connector

Date: 2026-07-03
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/notion-connector-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

All 4 cited reference paths verified (nango providers.yaml, llama-index notion base.py + test, composio fixture). No fabricated citation → no MUST-FIX.

## MUST FIX

(none — every cited path resolves; the plan explicitly frames the reuse-vs-new-code map + the no-refresh keystone)

## SHOULD TEST

### EC-1: the `last_edited_time` watermark cursor can MISS an edit made during a sync run (a page edited between fetch and cursor-write)
- **Affected question:** Q6
- **Family:** Consistency
- **Scenario:** Notion has no `changes` API; the incremental cursor is a `last_edited_time` watermark. If a page is edited AFTER the sync read it but BEFORE the watermark advances, the next sync (using the new watermark) skips it → a lost update. Google Drive's `changes` API doesn't have this gap (it's a change log).
- **Suggested halt-loop checkpoint:** "In Q6, state the watermark trade-off explicitly: advance the cursor to the OLDEST-unprocessed edit boundary (or overlap the window by re-scanning from `watermark - epsilon`) so an edit during the run is caught next time. Document that M11 re-ingest makes a re-scanned unchanged page a no-op, so a conservative (overlapping) watermark is cheap."

## DOCUMENT

### EC-2: Notion rich_text has a 2000-char-per-block limit + non-text blocks (image/file) — the reader flattens only `text.content`
- **Accepted risk:** Q5 (from composio `notion-append-text-blocks.json:206`) — Notion caps `text.content` at 2000 chars/block; the llama-index reader (`base.py:76-80`) extracts only `rich_text[].text.content`, skipping image/file/embed blocks. theo-rag's NotionConnector adopts the same text-only extraction for v1 (non-text blocks skipped with a logged reason). Documented; media blocks are a follow-up.

### EC-3: the factory generalization (`driveClientFactory` → `connectorFactory`) is a core edit to the M12 sync — the ONE expected change
- **Accepted risk:** Q6/D2 — M13's framework-generalization proof allows exactly one core edit: the sync's provider-specific factory becomes provider-dispatched (`connectorFactory(providerId, accessToken) → Connector`). The vault, connections table, resolveIngest, cursor semantics, and OAuthTokenService stay UNCHANGED. The blueprint must present this as the correct abstraction refinement (not a leak) with the reuse map.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q5 | 1 | 0 | 0 | 1 (EC-2) |
| Q6 | 2 | 0 | 1 (EC-1) | 1 (EC-3) |

**Verdict:** DISCOVERY PLAN OK — no MUST-FIX. The SHOULD-TEST (watermark-window overlap) is a halt-loop guard folded into `/discover-execute`; the 2 DOCUMENT notes (text-only extraction, the one core edit) are blueprint nuances. Proceeds to `/discover-execute`.
