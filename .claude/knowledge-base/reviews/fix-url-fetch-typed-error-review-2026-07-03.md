# Review: fix-url-fetch-typed-error (issue #68)

**Date:** 2026-07-03
**Reviewers (spawned agents):** 4 — architecture/error-handling, tests, cross-validation, security/tenancy
**Slice:** commits `d570424` (core) → `e718a37` (SRP extraction + review fixes) on `develop`
**Verdict:** READY_TO_MERGE

## Findings summary

| Severity | Initial | After fixes |
|---|---|---|
| BLOCKER | 0 | 0 |
| HIGH | 0 | 0 |
| MEDIUM | 4 | 0 (3 fixed in-scope; 1 pre-existing → issue #70) |
| LOW | 4 | 0 (all fixed) |
| INFO | several | — |

No BLOCKER or HIGH at any point. All in-scope MEDIUM/LOW fixed; the one out-of-scope pre-existing MEDIUM filed as a follow-up.

## MEDIUM findings

### Arch F1 — no server-side log on fetch failure → FIXED (`1e228fa`)
The over-broad `catch` coerced any throw into `UrlFetchError('network')` with no server-side log — a network-coerced failure (incl. a masked bug) was undiagnosable. `urlFetchErrorResponse` now logs `{url, kind, upstream_status, detail}` via `createJsonLogger` at the single boundary mapper (error-handling.md §3 step 5 + wiring-triad runtime-metric pillar). **Architecture reviewer re-verified: RESOLVED** (docLog logs the stripped `safeUrl`, no credential leak; JSON-escaped so no log forging).

### Tests F-1 — `upstream_status` body field unverified at HTTP level → FIXED (`e718a37`)
ADR-2 declares non-2xx upstream → 502 with `upstream_status`, but only the unit level asserted the error object's status. Added a contract test driving a non-2xx upstream → asserts `res.status===502` AND `body.upstream_status===503`.

### Tests F-2 — no HTTP happy-path regression guard → FIXED (`e718a37`)
The wired success path (resolving fetch → doc created) had no route-level test. Added a contract test: resolving fetcher → 2xx + `doc_` id.

### Sec F7 — PUT cancels the ingest job before the fetch → FILED as #70 (pre-existing, out of scope)
On PUT `/:id/url`, `tryCancelActiveJob` runs before the fetch; a 502 leaves a `processing` doc with a cancelled job (stuck). Pre-existing (the #68 fix only changed 500→502; the ordering predates it) and out of the strict #68 scope → filed as **issue #70** with repro + suggested fix (move cancel after a successful fetch), rather than scope-creeping this fix.

## LOW findings — all FIXED

- **F2 (client detail leak) → FIXED (`1e228fa`):** network-kind detail is now the opaque `the source URL could not be fetched`; contract test asserts the raw inner message (`SECRET-INNER-boom`) is not leaked. Arch reviewer re-verified RESOLVED.
- **Tests F-4 (weak oracle) → FIXED (`e718a37`):** the opaque-detail assertion is now a positive oracle (`body.detail === 'the source URL could not be fetched'`).
- **XV-1 (file ≤800 budget breached, 824) → FIXED (`e718a37`):** extracted the URL-fetch typed-error concern into a cohesive `documents-url-fetch.ts` module (SRP); `documents.ts` back to 726 LoC. Test file renamed to the paired `documents-url-fetch.test.ts` (testing.md §5).
- **Tests F-3 (RED not in git history):** noted; logically confirmed the tests fail pre-fix (500≠502). Process note, not a defect.

## Cross-validation (task-by-task)

| Task | Commit(s) | AC | DoD | Status |
|---|---|---|---|---|
| T1.1 UrlFetchError + fetchDocumentContent + fetchPinned typed throws | d570424 → e718a37 (extracted) | met | met | FULLY_IMPLEMENTED |
| T2.1 POST + PUT typed 502/413 | d570424 + 1e228fa | 5/5 | met | FULLY_IMPLEMENTED |
| T3.1 live issue-#68 repro | evidence in impl summary | 2/2 | met | FULLY_IMPLEMENTED |

- **GOAL metric — both halves VERIFIED:** contract tests assert 502-not-500 (ran green); live repro (`example.com → HTTP 502 {"error":"url_fetch_failed"}`, request log `status:502`, zero `[app.onError] unhandled`).
- CHANGELOG `[Unreleased] § Fixed` references #68. No Co-Authored-By. Commits on develop.
- Unresolved Question (504-vs-502 timeout) — honest, non-blocking (undici lacks a stable timeout discriminator; ADR-2 alt B defers it).

## Security & error-handling

- SSRF guard intact + still pre-fetch (EC-1 tests green; `url-safety.ts` untouched); private-IP/metadata → 422, not 502.
- No secret leak — client body opaque (F2), server log uses the userinfo-stripped `safeUrl`, JSON-escaped.
- Error semantics: 422 unsafe-URL (client) vs 502 gateway vs 413 oversize — correctly separated.
- A fetch failure is a clean no-op on the document ROW (fetch+catch before create/update on both routes). The queue-state exception on PUT is #70.
- Per-verb `rag:write` scope unchanged.

## Quality gates

- Unit + contract: 850 green (incl. 7 unit + 6 contract for #68). Integration (real PG): 103 green.
- `pnpm -r typecheck`: 0 errors. Lint: 0 errors/warnings on changed files.
- `/code-quality`: PASS.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER/HIGH; every in-scope finding fixed (not dismissed); the one out-of-scope pre-existing MEDIUM filed as #70. The fix closes the issue-#68 unhandled-500 with typed errors, is observable, secret-safe, SRP-clean (<800 LoC), and proven live.

## Spawned agents (audit trail)

architecture/error-handling (ARCH_HAS_FINDINGS → F1/F2 fixed + re-verified RESOLVED), tests (TESTS_HAS_FINDINGS → 2 MEDIUM + 2 LOW fixed), cross-validation (XVAL_HAS_FINDINGS → XV-1 fixed; XV-2/XV-3 INFO), security/tenancy (SEC_HAS_FINDINGS → F7 filed as #70; all else CLEAN).
