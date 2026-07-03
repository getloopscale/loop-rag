# Review: fix-webhook-openapi-and-put-cancel (#69 + #70)

**Date:** 2026-07-03
**Reviewers (spawned agents):** 4 — architecture/contract, tests, cross-validation, security/API
**Slice:** `dbaedb2` (fix) → `719a835` (review fixes) on `develop`
**Verdict:** READY_TO_MERGE

## Findings summary

| Severity | Initial | After fixes |
|---|---|---|
| BLOCKER | 0 | 0 |
| HIGH | 0 | 0 |
| MEDIUM | 3 | 0 (2 fixed in-scope; 1 pre-existing → #71) |
| LOW / INFO | several | 0 (fixed) |

No BLOCKER/HIGH at any point (cross-validation was CLEAN outright). All in-scope MEDIUM/LOW fixed; the one pre-existing MEDIUM filed as a follow-up.

## MEDIUM findings

### Sec F2 / Arch F3 — response schema conflated create vs read `secret` → FIXED (`719a835`)
The reused `WebhookEndpointSchema` documented `secret: string|null` on ALL responses, but reads (GET/list/PATCH) always redact `secret` to null. Security reviewer: not a leak (register-only, runtime `redact()` unchanged) but misleading. **Fixed** by deriving `WebhookEndpointReadSchema` (core, `WebhookEndpointSchema.extend({secret: z.null()})` — DRY, cannot drift) for the read responses; the create-201 keeps the secret-returning schema. Drift-guard test asserts create secret allows a string, read secret is null-typed.

### Tests F-69-1 — GET-list/read response surfaces unguarded → FIXED (`719a835`)
Only the POST-201 response was drift-guarded. Added assertions: the GET-list response wraps the endpoint read-shape in `items` (no `events`), and the create-vs-read secret distinction.

### Sec F5 — lockless read-modify-write / TOCTOU on the re-ingest handlers → FILED as #71 (pre-existing, out of scope)
Concurrent PUT `/:id/url` (or `/raw`) can double-enqueue or clobber `metadata.job_id`. **Pre-existing** — #70's reorder only *widens* the existing window; the same pattern is in PUT `/raw`. Both reviewers agreed it's not a new race class and does not block. Filed as **#71** with an optimistic-conditional-update fix recommendation, rather than scope-creeping #70 into a concurrency refactor.

## LOW / INFO — all FIXED

- **Tests F-70-1 (LOW):** parametrized the fetch-failure test over `pending` + `processing` (both cancellable).
- **Tests F-70-3 (INFO):** corrected the `put()` helper type annotation.
- **Arch F3 (LOW):** subsumed by the Sec F2 fix.
- **Arch F5 (LOW, benign):** the widened TOCTOU window — same as Sec F5 (→ #71).

## Cross-validation (task-by-task) — XVAL_CLEAN

| Task | Issue | Commit | AC | DoD | Status |
|---|---|---|---|---|---|
| T1.1 webhook OpenAPI reuse + drift-guard | #69 | dbaedb2 → 719a835 | met | met | FULLY_IMPLEMENTED |
| T2.1 PUT /:id/url cancel-after-fetch | #70 | dbaedb2 | met | met | FULLY_IMPLEMENTED |
| T3.1 integration + live evidence | — | dbaedb2 | met | met | FULLY_IMPLEMENTED |

- GOAL both halves VERIFIED: #69 drift-guard on `/v1/openapi.json` (requires `name`, no `events`) + live evidence (`required:['name','url']`, `{name,url}`→201, `{url,events}`→422); #70 handler spy test (fetch-failure → cancel NOT called; success → cancel called with the right job_id).
- #70 honestly proven by the deterministic spy test (a live stuck-processing repro would need a real in-flight job — non-deterministic; acknowledged, not claimed as live).
- CHANGELOG `[Unreleased] § Fixed` references #69 AND #70. No Co-Authored-By. Commits on develop.

## Security & contract

- **#69 no secret leak:** register-only OpenAPI; runtime `redact()` forces `secret: null` on every read path (unchanged). The read schema now documents this explicitly.
- **#69 doc-only:** runtime validation still `safeParse`s the same `.strict()` schemas; no field newly accepted/rejected.
- **#70 fetch-failure is a true no-op:** on 502/413 — no cancel, no chunk delete, no update, no enqueue. On success all run. Per-verb scopes unchanged.

## Quality gates

- core 581 + api 858 (unit+contract, incl. 6 #69 drift-guard + 3 #70 handler) + integration 103 — all green.
- `pnpm -r typecheck`: 0 errors. Lint: 0 errors/warnings on changed files.
- `/code-quality`: PASS.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER/HIGH; every in-scope finding fixed (not dismissed); the one pre-existing concurrency MEDIUM filed as #71. #69 collapses the webhook OpenAPI onto a single Zod source-of-truth (create/read views distinct + drift-guarded); #70 restores fetch-first-mutate-second so a failed re-ingest fetch leaves the job + document untouched.

## Spawned agents (audit trail)

architecture/contract (ARCH_HAS_FINDINGS → LOW/INFO, no blocker), tests (TESTS_HAS_FINDINGS → F-69-1 MEDIUM + LOWs fixed), cross-validation (XVAL_CLEAN), security/API (SEC_HAS_FINDINGS → F2 fixed, F5 → #71).
