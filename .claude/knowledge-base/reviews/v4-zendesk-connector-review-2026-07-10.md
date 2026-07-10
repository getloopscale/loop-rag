# Review: v4-zendesk-connector (ROADMAP-v4 M5)

**Date:** 2026-07-10
**Reviewers (spawned agents):** 1 adversarial Explore agent (Zendesk-specific: Basic-auth, cursor pagination, HTML body, api-key wiring, SSRF/security, test coverage) + deterministic gate re-validation
**Findings:** 9 total (BLOCKER: 0, HIGH: 1, MEDIUM: 3, LOW: 2, INFO: 3)
**Verdict:** READY_TO_MERGE

## Disagreement protocol (findings verified empirically, not by vote)

| Finding | Reviewer claim | Verdict after verification | Action |
|---|---|---|---|
| H-1 email `/`/`:` corrupts Basic auth | HIGH | **CONFIRMED** — `{email}/token:{apiToken}` is corrupted if email contains `/` or `:`; a 401 at first sync instead of a fail-fast 422 | **FIXED** — connect route now validates `^[^\s/:]+@[^\s/:]+$` (`invalid_email` 422) |
| M-1 empty help center untested | MEDIUM | CONFIRMED gap (path correct, unvalidated) | **FIXED** — `test_empty_help_center_terminates` |
| M-2 empty article body untested | MEDIUM | CONFIRMED gap | **FIXED** — `test_fetch_article_with_empty_body` |
| M-3 401 invalid token untested | MEDIUM | CONFIRMED gap (only 429 was tested) | **FIXED** — `test_401_invalid_token_throws_ZendeskApiError` |
| L-1 `has_more:true`+`links.next:null` | LOW | Code already terminates (`?? null`) — accepted; covered by empty-list test path | Documented (inline comment) |
| L-2 subdomain SSRF | LOW | **NOT a risk** — URL pinned to `.zendesk.com`; charset guard blocks dots/slashes/@ | Accepted (no change) |

## HIGH findings (fixed before merge)

### F1: email with `/` or `:` corrupts the Basic-auth credential
- Severity: HIGH → **RESOLVED**
- File: `packages/api/src/server/handlers/connectors.ts` (connect route, Zendesk branch)
- Evidence: `base64("{email}/token:{apiToken}")` — a `/` or `:` in `email` shifts the token boundary, producing a silently-wrong credential that fails only at first sync (401), not at connect.
- Fix: `const EMAIL = /^[^\s/:]+@[^\s/:]+$/` → `422 invalid_email` when the email is malformed. Regression test: `test_zendesk_connect_rejects_email_with_slash_422` (contract).

## MEDIUM findings (fixed before merge)

Three test-coverage gaps flagged by the reviewer, all added (the code paths were already correct; the review made them proven, not assumed):
- `test_empty_help_center_terminates` — `listArticleIds()` returns `[]` on an empty Help Center (loop terminates on first page).
- `test_fetch_article_with_empty_body` — `fetch` of an article with empty body yields `Title: …\n\n` (no crash).
- `test_401_invalid_token_throws_ZendeskApiError` — a 401 maps to the typed `ZendeskApiError` (was only asserted for 429).

## INFO (no action — intentional design)

- Article deletions not propagated (full-sweep, no set-diff) — documented follow-up, same as S3. The M11 sha-dedup keeps unchanged articles cheap.
- api-key axis wiring correct (`zendesk` ∈ `NON_OAUTH_PROVIDERS`; builder parses config; credential encrypted, never echoed; 503 fail-closed).
- 429 rate-limit typed + full-sweep restarts cleanly (no cursor to corrupt).

## Cross-validation summary (plan vs implementation)

| Plan task | Status |
|---|---|
| T1.1 zendeskDescriptor (api-key) | ✅ committed + tested |
| T1.2 connector/client (discover full-sweep, fetch title+body, Basic auth, 429 typed, config parse) | ✅ committed + tested |
| T2.1 worker dispatch (NON_OAUTH + builder) | ✅ committed + tested (worker-boot) |
| T2.2 connect route (rag:write, encrypt, 503, charset guard, **email guard added in review**) | ✅ committed + tested (contract) |
| T2.3 sync lifecycle (ingest, version bump, delete, revoked) | ✅ committed + tested (connector-sync) |
| T3.1 PG isolation (workspace-scoped + encryption-at-rest) | ✅ committed + tested (real Postgres) |

Coverage matrix: 6/6 tasks fully implemented, 0 diverged.

## Quality gates summary

- api tests: **1279 passed | 3 todo** (PASS)
- core tests: **725 passed** (PASS)
- typecheck (core + api): **0 errors**
- lint: 0 errors (pre-existing warnings in untouched files only)
- code-quality: **PASS** (`hard_caps_triggered: []`)
- real-PG isolation: **1 passed** (workspace-scoped + AES-256-GCM at rest)
- Wiring triad: descriptor → builder → factory → connect route → sync — pillar (a) caller present for every new symbol.

## Handoff decision

**READY_TO_MERGE** — 0 BLOCKER, the single HIGH fixed with a regression test, all 3 MEDIUM gaps closed, LOW items accepted/documented with rationale. No workaround; the connector is proven end-to-end without live Zendesk credentials (fake client / injected fetch + real-PG isolation + contract).
