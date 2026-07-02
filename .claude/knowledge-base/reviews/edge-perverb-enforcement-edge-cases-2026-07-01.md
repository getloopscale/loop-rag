# Discover Edge Case Review — edge-perverb-enforcement (M11)

Date: 2026-07-01
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/edge-perverb-enforcement-plan.md
Research questions analyzed: 6
Edge cases found: 5 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: retrievals / answers / answers-stream are POST but map to `rag:read`, not write
- **Affected question:** Q2
- **Family:** Interpretation
- **Scenario:** A naive "HTTP POST → write" rule would gate `POST /v1/retrievals`, `POST /v1/answers`, `POST /v1/answers/stream` as `rag:write`. They are POST only because they carry a query body; semantically they READ the corpus and mutate nothing. The DoD explicitly says retrievals→read, answers→read, answers-stream→read. A read-only key (the common RAG consumer) MUST be able to call them.
- **Impact:** Over-restriction — a `rag:read` key would 403 on the core retrieval/answer path, breaking the primary product use case.
- **Suggested fix:** Q2's route→verb table assigns verb by SEMANTICS: these three POST routes → `rag:read`. Document alongside `PUT /file`→write so the mapping is explicit, not method-derived.

### EC-2: the completeness test must skip wildcard-mount + non-concrete entries in `app.routes`
- **Affected question:** Q3
- **Family:** Format / Reference
- **Scenario:** Hono's `app.routes` includes the global middlewares mounted via `app.use('/v1/*', …)` (bearerAuth, rateLimit, observability) as entries with path `/v1/*` and method `ALL`, plus `app.use('*', …)`. If the completeness test treats those as "data routes lacking a scope guard", it produces false failures.
- **Impact:** The completeness test fails on framework middleware, not on a real gap — noise that masks real gaps.
- **Suggested fix:** Q3 — the test only asserts on entries whose path is a CONCRETE `/v1/...` (no `*`) AND method ∈ {GET,POST,PATCH,PUT,DELETE}; wildcard/`ALL` entries are skipped. The allowlist = {`/v1/healthz`, `/v1/openapi.json`} ∪ role-gated {members, api_keys, analytics}.

## SHOULD TEST

### EC-3: webhook_endpoints is currently UNGATED — verify the guard is ADDED, not merely allowlisted
- **Affected question:** Q2, Q4
- **Suggested halt-loop checkpoint / test:** the 6 webhook routes (`webhooks.ts:80-130`) have ZERO authz today. The blueprint MUST add per-verb scope guards to them (POST/PATCH→write, DELETE→delete, GET→read) — NOT add them to the exempt allowlist. A test asserts a `rag:read` key gets 403 on `POST /v1/webhook_endpoints` and 200 on `GET /v1/webhook_endpoints`.

### EC-4: guard-detection marker must be robust to middleware ordering + multiple middlewares
- **Affected question:** Q3
- **Suggested test:** a route with `requireScopeOnPrincipal('rag:read')` PLUS other middleware (e.g. rate-limit is global, but future per-route mw) must still be detected. The marker-on-function-property approach detects the guard regardless of position; a test mounts a probe route with the guard + asserts the completeness scanner finds it, and a probe route WITHOUT the guard + asserts the scanner flags it (positive + negative control for the test itself).

## DOCUMENT

### EC-5: OpenAPI `registerPath` defs are separate from real handlers — no double-count
- **Accepted risk / note:** `app.ts` calls `app.openAPIRegistry.registerPath(def)` for retrievals/answers/answers-stream (`app.ts:466-468`) — these populate the OpenAPI spec, NOT the Hono route table. `app.routes` reflects only the real `app.<verb>()` handlers. The completeness test reads `app.routes`, so there is no interaction; record it so nobody "fixes" a phantom mismatch between the OpenAPI registry and the route table.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q2 | 3 | 1 (EC-1) | 1 (EC-3) | 0 |
| Q3 | 2 | 1 (EC-2) | 1 (EC-4) | 0 |
| Q4 | 0 | 0 | 0 | 0 |
| (app.ts) | 1 | 0 | 0 | 1 (EC-5) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 2 MUST FIX absorb into v1.1: EC-1 (verb by semantics: retrievals/answers/stream→read) + EC-2 (completeness test skips wildcard/ALL entries + explicit allowlist). EC-3/EC-4 fold into the Q4 test plan; EC-5 documented. Plan otherwise sound (4/4 corners, 6 ≤ 15; reference verified: theo-memory `middleware.ts` + all 12 theo-rag register functions enumerated).
