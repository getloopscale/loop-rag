# Review: rag-sdk-mcp-surface-parity (M21)

**Date:** 2026-07-11
**Reviewers (spawned agents):** 3 parallel (architecture/DIP, tests/wiring, cross-validation/security)
**Findings:** 3 HIGH + 2 MEDIUM (all fixed in `8f49de1`); remainder INFO/LOW
**Verdict:** READY_TO_MERGE

## Scope

M21 diff `b5accbe..HEAD` — 24 files, +884/-26. Exposes the connectors platform (12 providers) + analytics on the SDK & MCP surfaces + connection-management API routes. Plan: `knowledge-base/plans/rag-sdk-mcp-surface-parity-plan.md` (SHIPPABLE 96.4). Code-quality audit: PASS.

## Findings (all HIGH/MEDIUM resolved before merge)

| Sev | File:line | Summary | Status |
|---|---|---|---|
| HIGH | `core/.../connect-params.ts` salesforce arm | union arm missing `instance_url`/`object`/`fields` → typed connect 422 vs server ConnectBody | **FIXED** 8f49de1 (arm mirrors server; tests added) |
| HIGH | `core/.../connect-params.ts` zendesk arm | wrong credential model (`refresh_token` vs Basic `subdomain`/`email`/`api_token`) → 422 | **FIXED** 8f49de1 (Basic-auth arm; tests added) |
| HIGH | `api/src/server/app.ts` | `resolveConnectionsRepository` called twice → two divergent in-memory stores (connect writes A, list/delete read B) | **FIXED** 8f49de1 (resolve once, share — like `collectionsRepo`) |
| MEDIUM | `connections.ts` delete | D4 delete-while-syncing TOCTOU window (delete not status-conditioned) | **FIXED** 8f49de1 (atomic `ne(status,'syncing')` in both impls + handler 409; repo regression test added) |
| MEDIUM | `mcp/tools.ts` connect_source desc | help text wrong for salesforce/zendesk | **FIXED** 8f49de1 |
| LOW | s010 `sdk_connect_then_sync` | asserts only "did not throw" on the 202-enqueue | Accepted (fire-and-forget; other subs assert ids) |
| INFO | connections.test.ts | route-level foreign-workspace 404 covered at store layer, not route | Accepted (store test proves isolation) |

## Cross-validation (plan ↔ implementation)

All 7 tasks (T0.1–T5.1) map to dedicated commits; all 7 Coverage Matrix gaps resolved; no scope creep (only lint-hygiene + drift-guard + audit artifacts beyond the plan tasks).

## Security

Per-verb scopes on every new route (`rag:read`/`rag:read`/`rag:delete`); every pg `list`/`delete` scoped by `workspace_id`; in-memory `owned()`-guarded. `presentConnection` omits the encrypted-credential columns; MCP `safeToolCall` never echoes the credential (asserted on success + error). Dogfood secret-scan CLEAN (no OAuth token in evidence). Dev vault key gated to the harness (production boot fail-closed unaffected).

## Gates

- `pnpm -r test` — PASS (api 1290, mcp 58, core + sdk green)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0 (M21 changed files: 0 warnings)
- `dogfood-run` — **DOGFOOD_PASS** (14 scenarios / 90 sub-cases, 0 regressions), re-run green after the review fixes
- `/code-quality` — PASS

## Handoff decision

READY_TO_MERGE. Next: `/release` (cuts develop→main PR + flips ROADMAP.md M21 [x] post-merge). Cross-repo companion: loop-console #191 (dashboard Connectors page + BFF proxy).
