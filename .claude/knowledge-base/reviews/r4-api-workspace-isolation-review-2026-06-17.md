# Review: r4-api-workspace-isolation

**Date:** 2026-06-17
**Reviewers (spawned agents):** 3 (security-architecture, tests-regression, cross-validation)
**Findings:** BLOCKER 0 · HIGH 0 · MEDIUM 0 (both review MEDIUMs resolved) · LOW 1 (deferred) · INFO many
**Verdict:** ✅ **READY_TO_MERGE**

## Scope

Slice 1 of multi-tenant workspace isolation — closes the IDOR gap from the
2026-06-17 security audit. Commits `4e616bf~1..HEAD`:

| Commit | Phase |
|---|---|
| 027f8ca | P1 — schema (workspaces + api_keys + workspace_id) + migration 0003 |
| e231596 | P2 — Principal + resolvePrincipal + ApiKeyAuthVerifier |
| 1c6f097 | P3a — collections scoping |
| f17e68a | P3b-c — documents/chunks(gate)/worker scoping |
| 40c360b | P3d — webhook_endpoints scoping |
| ce4542b | P5 — remove ACK_NO_AUTH guard + wire ApiKeyAuthVerifier |
| 5b01fe0 | P4+P6 — IDOR regression suite + CHANGELOG |
| bf3bdb0 | review fixes — close IDOR-suite coverage gaps |

## Consolidated findings

### BLOCKER / HIGH / MEDIUM
**None.** All three reviewers agree the IDOR fix is correct and complete with no
residual cross-workspace leak. The two MEDIUM findings (raised by tests-regression)
were **test-coverage gaps, not correctness defects**, and are now **resolved** in
`bf3bdb0`:
- ✅ genuine cross-tenant chunks test (both routes, ws_b → 404)
- ✅ webhook_deliveries cross-workspace test (ws_b sees none of ws_a's audit log)
- ✅ documents PATCH cross-workspace assertion (was LOW)

### LOW (deferred, non-blocking)
- **Drizzle migration-snapshot metadata gap** — `meta/_journal.json` has an idx-2
  gap (pre-existing un-journaled `0002_add_text_search.sql`) and no
  `0003_snapshot.json`. The `0003_workspace_isolation` migration is registered and
  applies; the project's real DB-setup mechanism is `drizzle-kit push` (schema.ts is
  source of truth), so migration files/snapshots are documentation. `drizzle-kit
  generate` reports "no schema changes" so it won't regenerate. Tracked as a
  follow-up hygiene fix; does not affect the IDOR closure or runtime.
- **503-vs-500 on DB lookup failure** — if the api_keys lookup throws (pool
  configured but DB transiently unreachable), it surfaces as Hono 500 rather than
  the plan's specified 503. Not a leak (a thrown lookup never returns a Principal,
  so it cannot mis-scope). Follow-up.
- **Integration DBs need migrate/`db:push` re-run** — migration 0003 drops the
  global `collections_name_unique` for a per-workspace composite; the 8 PG-gated
  integration suites (skipped without `THEORAG_PG_URI`) need the schema re-pushed.

## Security verdict (adversarial leak hunt)
> "any unmitigated cross-workspace leak? **no**" — security-architecture reviewer.

Every `/v1` object is workspace-scoped from the Principal; `create` stamps
`workspace_id` from the Principal never the request body (forge closed); cross-
workspace → **404** (no existence side-channel); chunks gate on document ownership
on **both** routes; webhook fan-out (`listActive`) is workspace-scoped and the
unscoped internal delivery methods are not HTTP-addressable; the worker threads
`workspace_id` end-to-end via the job payload; auth resolves a Principal with
revoked→401 and a safe single-tenant dev collapse; migration 0003 is non-destructive
and order-safe.

## Cross-validation
All 6 plan phases (P1–P6) and all 11 grill decisions (Q1–Q11) **COVERED** with
file:line evidence, or correctly **DEFERRED** to Slice 2 (`workspace_users` / human
members / RLS — confirmed absent). CHANGELOG `[Unreleased]` updated (Rule 6); all
commits on `develop`; zero `Co-Authored-By` trailers.

## Quality gates
- `@usetheo/rag-api` tests: **390 passed** | 35 skipped (PG integration) | 3 todo.
- `@usetheo/rag` (core) tests: **335 passed**, no type errors.
- `tsc --noEmit` both packages: PASS.
- `pnpm audit`: No known vulnerabilities.
- Working tree clean (excl. gitignored security-output).

## Handoff decision
**READY_TO_MERGE.** No BLOCKER/HIGH/MEDIUM. The IDOR gap is closed and proven by a
7-case 2-workspace regression suite covering every workspace-addressable surface.
Three LOW follow-ups (drizzle snapshot hygiene, 503-mapping, integration-DB re-push)
are tracked and non-blocking. Next: `/release` to cut develop→main, or continue to
Slice 2 (`r4-api-workspace-members`).
