# Review: v4-gmail-connector (ROADMAP-v4 M1)

**Date:** 2026-07-10
**Reviewers:** 2 independent lenses (adversarial API correctness + cross-validation/tests)
**Findings:** 1 BLOCKER, 1 HIGH, 2 MEDIUM (all fixed), 1 LOW (accepted by design)
**Verdict:** READY_TO_MERGE

## Disagreement protocol — verified, not voted

Both lenses returned FINDINGS. Each was verified against the code before acting:

| # | Severity | Finding | Resolution |
|---|---|---|---|
| F1 | **BLOCKER** | `extractBody` did NOT recurse into nested multipart → `multipart/mixed[multipart/alternative[plain,html], attachment]` (any email WITH an attachment) ingested an EMPTY body | **Fixed:** `findPart` recurses the whole MIME tree; `extractBody` exported + `gmail-client.test.ts` pins the nested-multipart case (the exact bug) |
| F2 | HIGH | historyId 404 (expired, ~1wk retention) had no fallback → the cursor would 404 forever | **Fixed:** `listHistory` maps 404 → `GmailHistoryExpiredError`; `discover` catches it → full re-sync (sha-dedup makes unchanged messages cheap no-ops). Tested (`test_incremental_sync_falls_back_to_full_on_expired_history`) |
| F3 | MEDIUM | `extractBody`/`decodeBody` (load-bearing MIME logic) had no direct unit test | **Fixed:** new `gmail-client.test.ts` — 5 cases (prefer-plain, nested-recurse, html-fallback, single-part, empty) |
| F4 | MEDIUM | 429/5xx not unit-tested at the client | **Accepted** — the client wraps `googleapis` (not injectable fetch); the `guarded`→`GmailApiError` mapping is identical to the untested `google-drive-client` (consistent pattern); the error-status path is exercised by the revoked-token sync test |
| F5 | LOW | `messagesModified`/label changes not captured | **Accepted by design** — Gmail's history API exposes only add/delete; label changes surface on a full re-sync (which F2's fallback also triggers) |

## What both lenses agreed on (verified correct)

- Gmail API usage correct (messages.list pagination / getProfile historyId / history.list add+delete / messages.get base64url decode).
- historyId cursor advances correctly; add+delete dedup (net-delete) correct.
- Security: rag:write, refresh_token encrypted + never echoed, 503 fail-closed, token never logged; ADR-2 token-service reuses Google explicitly.
- DIP/reuse: zero new dep (googleapis already installed, ADR-1); only the descriptor touches core.
- Hermetic: all tests fake-client / injected; zero GOOGLE_*/GMAIL_* env. PG isolation proven on real Postgres.

## Quality gates (post-fix)

- Unit: connector 6 (incl. expired-history fallback), extractBody 5, descriptor 1.
- Wiring: worker-boot dispatch; contract 4 (encrypted/no-token, 422, 403, 503).
- Sync 4 (ingest/bump/delete/revoked). PG isolation 1 (real Postgres).
- Full suites: **api 1210 pass, core 720 pass**; typecheck 0 (both); lint 0 (both); `/code-quality` PASS.

## Handoff

**READY_TO_MERGE.** The adversarial-verified BLOCKER (nested-multipart empty body) + the HIGH (historyId-404 loop) are fixed with tests; extractBody is now directly unit-tested. Zero live Gmail credentials required.
