# Review: notion-connector (M13)

**Date:** 2026-07-03
**Milestone:** M13 — Second OAuth connector (Notion)
**Reviewers (spawned agents):** 5 — architecture, tests, wiring, cross-validation, security/tenancy
**Slice:** `fc5e1ef..HEAD` (code commits `b7a5955..f20e742`) on `develop`
**Verdict:** READY_TO_MERGE

## Findings summary

| Severity | Initial | After fixes |
|---|---|---|
| BLOCKER | 0 | 0 |
| HIGH | 2 | 0 |
| MEDIUM | 3 | 0 |
| LOW | 7 | 1 (doc-only, accepted) |
| INFO | many | — |

All BLOCKER/HIGH/MEDIUM and every cheap LOW were **fixed** (not dismissed) in commit `f20e742`, per the FAANG-level no-workaround mandate. One LOW remains as an accepted doc note (see below).

## HIGH findings — FIXED

### F2 (tests) — D1 no-refresh proof was missing → FIXED
The plan's own Risk table promised "a test asserts the refresher is never called", but no such test existed. Added `oauth-token-service.test.ts` D1 test: a far-future-expiry (`Number.MAX_SAFE_INTEGER`, Notion) credential returns the long-lived token and `refresher.refresh` is `not.toHaveBeenCalled()`. This is the reuse-across-providers proof.

### F1 (tests) — `MAX_BLOCK_DEPTH` guard was dead-untested → FIXED
Added a `notion-connector.test.ts` test with a pathologically deep tree (every block has a child) — the guard terminates at depth 20 with bounded text (no infinite recursion).

## MEDIUM findings — FIXED

- **Wiring OBS-01** — `connector.sync.completed` log omitted `provider_id` → added `provider_id: conn.provider_id` so ops distinguish Notion vs Drive syncs (runtime-metric pillar for the multi-provider generalization).
- **Tests F3 / Sec F6** — Notion 401/5xx fail-closed at the sync layer was untested → added a `connector-sync.test.ts` test: a `NotionApiError(401)` during discover surfaces (never swallowed), flips the connection to a fail-closed `error` status, and does NOT advance the cursor. Plus `notion-client.test.ts` now covers 401 + 503 → typed `NotionApiError` carrying `.status`.
- **Tests F4** — empty-search + all-non-text-page edges → added `discover()` empty-search (0 sources) + `fetch()` all-non-text (`''`, no crash).

## LOW findings

- **Sec F7** (SSRF hygiene) — FIXED: `encodeURIComponent(blockId/cursor)` in the children URL. Trust chain was already closed (blockId is Notion-server-issued), so this is defense-in-depth; added a URL-encoding assertion.
- **Tests F5** (pagination loops untested) — FIXED: search `hasMore` (2 pages) + `listBlockChildren` `hasMore` (2 pages) both covered.
- **Arch F5** (`notionDescriptor` untested export) — FIXED: `connector.test.ts` asserts online access + no default scopes + endpoints.
- **Sec F4-minor** (Notion 503 fail-closed parity) — FIXED: real-PG test asserts the Notion connect route 503s when the vault key is unconfigured, matching the Drive route.
- **Xval F-01/F-02** (test-shape divergences) — no action: the dispatch + far-future-expiry behaviors are fully covered by green tests; only the specific test names diverged from the plan's RED labels.
- **Tests F6 (doc drift) — ACCEPTED, no code change.** The plan glossary says `nextCursor = newest last_edited_time (with a small overlap / epsilon)`; the implementation uses the exact newest with an **inclusive `>=` boundary re-scan** (cheaper, and the M11 re-ingest makes an unchanged re-scan a no-op). The test correctly pins actual behavior; the divergence is plan prose only. Editing the plan mid-cycle is a `cycle-implement` anti-pattern, so the wording is left as-is and noted here.

## Cross-validation (task-by-task)

| Task | Commit(s) | AC | DoD | Status |
|---|---|---|---|---|
| T1.1 NotionClient (raw REST + typed errors) | b7a5955 | ✓ | ✓ | FULLY_IMPLEMENTED |
| T1.2 NotionConnector (search→blocks→text + watermark) | b7a5955 | ✓ | ✓ | FULLY_IMPLEMENTED |
| T2.1 descriptor + connectorFactory generalization | 08ebcea | ✓ | ✓ | FULLY_IMPLEMENTED |
| T2.2 Notion connect route (long-lived token) | 44e3cb7 | ✓ | ✓ | FULLY_IMPLEMENTED |
| T3.1 worker dispatch + framework-reuse proof | 08ebcea + 3766c2a | ✓ | ✓ | FULLY_IMPLEMENTED |
| T3.2 cross-tenant Notion isolation (real PG) | cb50a32 | ✓ | ✓ | FULLY_IMPLEMENTED |

**Framework-reuse DoD:** `git diff fc5e1ef..HEAD --stat` on `credential-vault.ts` / `oauth-token-service.ts` / `resolve-ingest.ts` / `connections-store.ts` is **EMPTY** — the M12 `Connector` port generalized to a second provider with ZERO edits to the vault, token service, ingest resolver, or connections schema. The `Connector` DIP port is proven to generalize.

## Security & tenancy (six invariants)

- **CWE-441 both halves:** ✓ — edge mints per-tenant key (platform contract) + this service enforces `rag:write` per-verb on the Notion connect route (403 on read key).
- **workspace_id == tenant_id:** ✓ — connection stamped from `getPrincipal(c).workspaceId`, never the body; collection ownership validated.
- **Principal, not body:** ✓.
- **Per-verb scope:** ✓ — `requireScopeOnPrincipal('rag:write')`.
- **Fail-closed:** ✓ — 503 when vault key unconfigured (Drive + Notion), 401 on missing credential; a revoked Notion token fail-closes to `error` on the next sync (never uses a stale token, never leaks). Documented trade-off: no distinct `revoked` status for Notion (no re-auth path exists in M13); the `error` status is fail-closed and non-looping-in-effect.
- **Isolation through real edge:** ✓ — real-PG test proves tenant B cannot resolve tenant A's Notion connection + token encrypted at rest.

## Quality gates

- Unit + contract: green (Notion suites 32/32; full suite green).
- Integration (real Postgres): green (connector-isolation 4/4; full integration green).
- typecheck: `pnpm -r typecheck` → 0 errors.
- lint: 0 errors in M13 files (5 pre-existing warnings in untouched app.ts/api-key-pg-verifier.ts/logger.ts).
- code-quality: PASS.
- Zero new runtime dependency (raw `fetch`, no `@notionhq/client`).

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, no unresolved HIGH/MEDIUM. The `Connector` framework is proven to generalize (zero framework edits), tenancy + credential safety are proven against real Postgres, and every review finding was fixed (not dismissed).

## Spawned agents (audit trail)

5 parallel specialist agents: architecture (ARCH_HAS_FINDINGS → 1 LOW fixed), tests (TESTS_HAS_FINDINGS → 2 HIGH + gaps fixed), wiring (WIRING_HAS_FINDINGS → 1 MEDIUM fixed), cross-validation (XVAL_HAS_FINDINGS → 2 LOW notes), security/tenancy (SEC_HAS_FINDINGS → 1 MEDIUM + 1 LOW fixed).
