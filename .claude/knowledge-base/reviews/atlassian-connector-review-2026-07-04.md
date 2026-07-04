# Review: atlassian-connector (M18)

**Date:** 2026-07-04
**Reviewers (spawned agents):** 5 in parallel — architecture, test-quality, wiring, cross-validation, security/domain
**Findings:** 30 total (BLOCKER: 0, HIGH: 0, MEDIUM: 4, LOW: 14, INFO: 12)
**Verdict:** READY_TO_MERGE

All 5 agents ran against the M18 slice (`git log main..develop` M18 commits `83ef191`..`b9ab6cd`). Wiring, cross-validation, and security returned **READY**; architecture and test-quality returned **CONCERNS** (no BLOCKER/HIGH). Every genuine defect — the 1 MEDIUM correctness issue + all merge-relevant MEDIUM/LOW items — was **remediated** in commit `89221eb`; the residue is INFO/LOW documented backlog tied to inherited patterns or edge-config.

## Consolidated severity matrix (post-remediation)

| Sev | Finding | Source | Disposition |
|---|---|---|---|
| MEDIUM | ARCH-M18-01 — `resolveCloudId` bypassed the shared typed-error taxonomy: a 429/401 at accessible-resources became an untyped error (429 not retried, 401 not fail-closed→revoked) | architecture | **FIXED** — non-2xx now routes through `atlassianError()` (429 retryable, 401/403 fatal); `AtlassianNoResourceError` reserved for the empty-2xx case. +2 tests |
| MEDIUM | M18-TQ-01 — 403 (permission-lost) fatal class never asserted (only 401); plan Failure-scenarios promised 401/403 | test-quality | **FIXED** — 403 fatal test added to both clients |
| MEDIUM | M18-TQ-02 — Retry-After DURATION not asserted (tests used `noSleep`, only counted attempts) | test-quality | **FIXED** — sleep spy asserts `retryAfter*1000` |
| MEDIUM | M18-TQ-03 — jira-client bundled 3 behaviors in one `it` (testing.md §3) | test-quality | **FIXED** — split into 5 single-behavior tests |
| LOW | M18-SEC-JSON-02 — refresher `res.json()` before `!res.ok` → non-JSON body = raw SyntaxError | security | **FIXED** — guarded `json()` → typed `OAuthRevokedError('error')` |
| LOW | XV-02 — jira `fetch` used the human key (rename-fragile) instead of the immutable id | cross-val | **FIXED** — fetch by `ref.externalId` (immutable id; Jira REST accepts both) |
| LOW | M18-SEC-CQL-01 / ARCH-M18-03 — watermark interpolated unescaped into CQL/JQL (not reachable — server-written cursor) | security, arch | **FIXED (defense-in-depth)** — shared `parseSince` now validates RFC3339 shape, rejecting any non-timestamp; +injection-defense tests |
| LOW | ARCH-M18-02 — `parseSince` duplicated across both connectors | architecture | **FIXED** — extracted to shared `atlassian-cursor.ts` (mirrors resolveCloudId); +test |
| LOW | M18-SEC-CLOUDID-03 — cloudId interpolated into REST path (not exploitable — fixed host) | security | **FIXED (defense-in-depth)** — `encodeURIComponent(cloudId)` in both clients |
| LOW | WIRE-M18-04 — `parseRetryAfter` exported but internal-only (peers keep private) | wiring | **FIXED** — dropped the `export` |
| LOW | ARCH-M18-05 — dead `.filter(b !== undefined)` after `?? ''` in jira getIssue | architecture | **FIXED** — simplified |
| LOW | M18-TQ-04 — jira-client missing 5xx retryable test | test-quality | **FIXED** — added |
| LOW | M18-TQ-05 — ADF tests missed blockquote/codeBlock/real-nested-list/table | test-quality | **FIXED** — 3 cases added |
| LOW | M18-TQ-06 — jira sync case missing re-sync no-op assertion | test-quality | **FIXED** — added |
| LOW | ARCH-M18-04 — deletions not purged (CQL/JQL search can't return deleted objects) | architecture | **DOCUMENTED** — KNOWN LIMITATION comment in both connectors + backlog note (real gap, deferred; needs a reconcile pass, out of M18 scope) |
| LOW | WIRE-M18-01/02/03 — thin throttle/skip observability (no per-connector onSkip; silent retry sleep) | wiring | **DEFER** — skips ARE logged at the sync layer (`connector.sync.source_skipped`); parity with peers; optional backlog |
| LOW | ARCH-M18-06 — nested-ternary dispatch in buildConnectorFactory | architecture | **DEFER** — pre-existing M12 pattern, not an M18 regression |
| LOW | M18-SEC-ROTATE-04 — rotation-persist failure loses the rotated token (fail-closed reconnect) | security | **DEFER** — mirrors MS-365, fail-closed, no leak; accepted |
| INFO | XV-01 / M18-TQ-07 — plan AC prose said `.reason` but code/test use `.nextStatus` | cross-val, test | **NOTED** — code + test internally consistent; plan prose is stale (cosmetic) |
| INFO | M18-SEC-SCOPE-05 / EDGE-E2E-06 — read-only scope + per-provider hermetic edge e2e are edge-config/inherited | security | **NOTED** — descriptor declares read-only scopes; edge ForwardAuth isolation inherited from the shared `/v1/connectors/*` surface (ADR 0005) |

## Inviolable invariants (security agent — all 6 HOLD for confluence + jira)

1. **CWE-441 both halves** — HOLDS (edge-strip inherited; `requireScopeOnPrincipal('rag:write')` on both connect routes + sync).
2. **workspace_id == tenant_id** — HOLDS (stamped from Principal, never body; real-PG proves tenant B cannot resolve).
3. **Resolve Principal, never trust body** — HOLDS.
4. **Per-verb scope** — HOLDS (`rag:write`; read key → 403).
5. **Fail closed** — HOLDS (missing vault → 503; invalid_grant → revoked; fatal token → fail closed).
6. **Isolation proven through real edge** — HOLDS (store + connect-route isolation freshly proven per provider_id; edge ForwardAuth inherited).

## Quality gates (post-remediation)

- api unit+contract: **1139 passed** (+14 remediation tests) | 3 todo
- core: 586 · sdk: 56 · mcp: 53
- real-PG integration: 30 files / **136 passed** (atlassian isolation 5/5)
- `pnpm -r typecheck`: **0 errors** · lint: **0 errors** (6 pre-existing warnings, none in M18 files)
- `/code-quality`: PASS (delta clean; forced-TS false-positives documented)

## Cross-validation tally (11 plan tasks)

Plan tasks: 11 · fully implemented: 11 · partial: 0 · missing: 0 · diverged: 0. All 7 load-bearing claims verified: zero new deps · explicit atlassian refresh branch (R5) · two free-text provider_ids (ADR-1) · lazy-cached cloudId (ADR-5) · in-house ADF (ADR-4) · Confluence external_id=page id / Jira external_id=immutable issue id · reuse-critical files (syncConnection / OAuthTokenService / cursor / resolveIngest / store / schema) provably untouched.

## Spawned agents (audit trail)

- architecture (ae6b5e0e) · test-quality (ad1634a8) · wiring (a0169cb6) · cross-validation (afcd36fc) · security/domain (a43ff8bf)

## Handoff decision

**READY_TO_MERGE.** Zero BLOCKER, zero HIGH. The 4 MEDIUM (1 correctness + 3 test) and all merge-relevant LOW items are remediated in `89221eb` with tests (including a real query-injection defense on the shared `parseSince` and the cloudId typed-error taxonomy fix). The one documented functional gap (deletions not purged on the search axis) is a known limitation shared by any search-based connector, commented in-code and deferred to a reconcile-pass backlog — out of M18 scope.
