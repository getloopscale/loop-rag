# Review: connector-foundation (M12)

**Date:** 2026-07-03
**Reviewers:** 4 specialist agents (security, architecture, tests+cross-validation, wiring+data-pipeline) + 2 adversarial re-review agents
**Verdict:** READY_TO_MERGE

## Findings summary

| Round | BLOCKER | HIGH | MEDIUM | LOW/INFO |
|---|---|---|---|---|
| Initial review | 1 | 3 | ~8 | several |
| After fixes (re-review) | 0 | 0 | 0 open | 4 accepted |
| Final | 0 | 0 | 0 | 4 documented follow-ups |

## BLOCKER — RESOLVED

- **M12-SEC-01 — predictable vault key.** The credential vault fell back to a source-constant key (`Buffer.alloc(32,7)`) when `CONNECTOR_VAULT_KEY` was unset while the connect route mounted unconditionally → a pool-backed deploy that forgot the env var would store real OAuth refresh tokens under a public key (encryption-at-rest void, fail-closed invariant violated). **Fix:** `resolveCredentialVault` returns `undefined` in a pool-backed app with no key → the connect route returns `503 connector_vault_unconfigured` BEFORE any encryption; the fixed key is confined to the in-memory dev/test path; the worker registers the sync only when the env key is present. **Verified end-to-end against live Postgres** (503 confirmed by the re-review agent).

## HIGH — all RESOLVED

- **HIGH-1 (EC-1) — revoked/expired connection re-attempt loop + TOCTOU single-flight.** Fixed with an atomic `claimForSync` compare-and-set (`UPDATE ... WHERE status IN ('active','error') RETURNING`) — a revoked/expired connection fails the CAS and is skipped (no token re-attempt); the CAS also makes single-flight real. Test asserts `resolveAccessToken` is never called for a revoked connection.
- **HIGH-2 (EC-2) — streaming not proven.** Test asserts the exact fetch→ingest interleave order (bounds memory to one file).
- **HIGH-3 — `rag:write` 403 not asserted.** Negative test: a read-only key → 403 on both connector routes (CWE-441 per-verb scope).

## MEDIUM — RESOLVED

- Collection ownership (404 on foreign collection); `emitVersionCreated` wired in the worker (connector version bumps emit `document.version_created`); enqueue-pillar test (synced doc enqueues `INGEST_DOCUMENT`); dead `isRetryable` branch removed; real `invalid_grant` → `OAuthRevokedError` mapping test.

## Accepted / documented (LOW/INFO, post-merge follow-ups)

- `vault.redact()` defined + tested but not wired to a production log path (no credential-object logged today).
- No `connector.sync.failed` log on the error path (only `connector.sync.completed` on success).
- Split-brain: sync route 202 even if the worker lacks the connector env (documented inline; user-facing note is a follow-up).
- `connector-sync` returns the pre-claim status on a concurrent skip (cosmetic).
- File-size budget on 4 pre-existing files (not M12-introduced).

## Quality gates

- core 580 + api 816 green (verified live); real-PG integration 6 green.
- `pnpm -r typecheck` clean; `pnpm --filter @usetheo/rag-api lint` 0 errors.
- M11 `documents-reingest` preserved after the `resolveIngest` extraction (backward compat).
- CHANGELOG updated; deps CVE-clean (googleapis@173 + google-auth-library@10); secrets never logged/returned; `.env` gitignored.

## Reviewer convergence

The initial review's BLOCKER (predictable vault key) was flagged independently by 3 of 4 agents (security, architecture, wiring) — high-confidence signal. The re-review verified the fix behaviorally (live-PG 503), not by test-existence alone.

## Handoff

READY_TO_MERGE → `/release`.
