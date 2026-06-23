# Discover Edge Case Review — rag-analytics

Date: 2026-06-23
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/rag-analytics-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

All cited reference paths verified to exist AND contain the claimed content:
- `r2r/py/core/providers/database/limits.py:34-43` (`request_log` schema: time/user_id/route) + `:212-219` (`log_request` write) + `base_router.py:140-148` (`finally` POST/DELETE wiring) — confirmed by read.
- `anythingllm/server/models/eventLogs.js:4-23` (fail-soft `try/catch`→null wrapper) + `schema.prisma:270-278` (`event_logs`: event/metadata/userId/occurredAt) — confirmed by read.

## SHOULD TEST

### EC-1: ast-grep JS patterns for member calls may miss `EventLogs.logEvent(...)`
- **Affected question:** Q2 (and Q3's call-site mapping)
- **Suggested halt-loop checkpoint:** Q2 Fase A uses `ast-grep -p 'logEvent($$$)'` — a JS member call `EventLogs.logEvent(...)` may not match a bare-callee pattern. Add the checkpoint: "if the ast-grep map returns 0 hits, fall back to `grep -rn 'logEvent(' server/` before marking Fase A exhausted." This avoids a false BLOCKED on a method that demonstrably exists (`eventLogs.js:4`).

## DOCUMENT

### EC-2: r2r identity is `user_id`; our analytics is workspace-scoped
- **Affected question:** Q1
- **Accepted risk:** r2r's `request_log` keys on `user_id UUID`. Our multi-tenant model scopes everything to `workspace_id` first (per the store-triad convention where every method takes `workspaceId`). The blueprint MUST map r2r's identity column to OUR `workspace_id` (mandatory) + optional `user_id`, NOT copy a user_id-only shape. Interpretation note, not a plan change — recorded so the executor adapts rather than transcribes.

### EC-3: token/cost field SOURCE is an implementation decision, out of discovery scope
- **Affected question:** Q1 (schema shape)
- **Accepted risk:** the baseline established the answer pipeline currently discards `LlmResponse.usage` (token/cost is not on `Answer`). WHETHER to plumb usage through `packages/core` to record real token counts is an **implementation-plan ADR** (`/to-plan`), NOT a reference-discovery question — no reference can answer it. The blueprint should recommend the privacy-clean SCHEMA (which MAY include optional token columns) but explicitly DEFER the "plumb usage through core vs record null" decision to the M5 plan. Keeps the discovery from scope-creeping into a code-design choice.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 2 | 0 | 0 | 2 (EC-2, EC-3) |
| Q2 | 1 | 0 | 1 (EC-1) | 0 |
| Q3 | 0 | 0 | 0 | 0 |
| Q4 | 0 | 0 | 0 | 0 |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 0 | 0 | 0 | 0 |

**Verdict:** DISCOVERY PLAN OK — 0 MUST FIX. EC-1 adds a grep-fallback checkpoint (method robustness); EC-2/EC-3 are interpretation/scope notes that keep the blueprint adapting r2r's shape to our workspace model and deferring the token-plumbing code decision to `/to-plan`.
