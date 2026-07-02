# Edge Case Review — edge-perverb-enforcement (M11 implementation plan)

Date: 2026-07-01
Plan analyzed: .claude/knowledge-base/plans/edge-perverb-enforcement-plan.md
Tasks analyzed: 5 (T1.1, T2.1, T2.2, T3.1, T3.2)
Cases found: 4 (EDGE: 1, NEGATIVE: 3 | MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

> The DISCOVER-phase edge-case review already absorbed the discovery-level edges (verb-by-semantics,
> wildcard skip, webhook hole, marker robustness). This review targets NEW implementation-level edges in
> the task decomposition — chiefly the conditional route registration in `app.ts`.

## MUST FIX

### EC-1: retrievals/answers/answers-stream are registered CONDITIONALLY — the completeness + matrix tests must inject deps so ALL routes mount
- **Affected task:** T3.1, T3.2
- **Kind:** NEGATIVE (test builds an incomplete app → false pass / untestable routes)
- **Family:** State / Coverage
- **Scenario:** `app.ts:494-509` registers `registerRetrievalsRoutes` inside `if (retriever !== undefined)` and `registerAnswersRoutes`/`registerAnswersStreamRoute` inside `if (pipeline !== undefined)`. `retriever`/`pipeline` are undefined for a bare `createApp()` (no embedder configured). So a completeness test over `createApp().routes` would NOT see the three read-semantics routes (false "complete"), and the scope×verb matrix could not exercise them.
- **Impact:** The two most security-relevant read routes (retrievals/answers) escape both the completeness proof and the matrix — the CWE-441 proof would have a hole exactly where the product's core path is.
- **Suggested fix:** Both tests build the app with injected deps so every conditional route mounts, reusing the existing stub pattern (`analytics-emit.contract.test.ts:110-111`): `createApp({ retriever: makeStubRetriever(), embedder: createStubEmbedder({ dimensions: 1536 }) })` (pipeline is derived from embedder+retriever). Add this to T3.1/T3.2's "Deep file dependency analysis". The completeness test asserts retrievals/answers/answers-stream ARE present AND guarded.

## SHOULD TEST

### EC-2: `SCOPE_GUARD_MARKER` symbol identity across module instances
- **Affected task:** T1.1, T3.1
- **Kind:** NEGATIVE (test-infra false failure)
- **Suggested test:** the marker is a module-level `Symbol()` — identity holds only within a single module instance. If the test imported `auth.ts` via a different specifier than the app, the symbols would differ and the scanner would falsely flag guarded routes. Mitigation is already in the plan (T3.1 positive-control self-test): a guarded probe route MUST be detected — if symbol identity broke, that control fails loudly as a test-infra error, never a silent false-pass. Confirm the positive control imports the SAME `requireScopeOnPrincipal`/`SCOPE_GUARD_MARKER` the app uses (relative `./auth.js`, not a dist alias).

### EC-3: documents-content routes also depend on pipeline/queue injection
- **Affected task:** T3.1
- **Kind:** NEGATIVE (partial mount)
- **Suggested test:** `registerDocumentsContentRoutes` (`app.ts:515`) receives `pipeline`/`queue`; verify it still mounts its 3 routes (incl. `PUT /file`) under the injected-deps app used by T3.1 — if it is also conditionally gated, include whatever dep it needs so the completeness scan sees `PUT /v1/documents/:id/file`. Assert that specific route is present + write-guarded.

## DOCUMENT

### EC-4: `/v1/openapi.json` + `/v1/healthz` appear in `app.routes` as concrete GET routes
- **Kind:** EDGE (valid non-data routes at the boundary)
- **Accepted risk:** both are real GET entries in `app.routes` (healthz via `registerHealthzRoute`, openapi via the OpenAPIHono doc route). They are in the EXEMPT allowlist, so the completeness scanner passes them without a scope guard. Recorded so nobody "fixes" them by adding a data scope (they must stay unauthenticated — `AUTH_EXEMPT_PATHS` in `middleware/auth.ts:22`).

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 1 (EC-2) | 0 | 1 | 0 |
| T3.1 | 1 (EC-4) | 3 (EC-1,2,3) | 1 (EC-1) | 2 | 1 |
| T3.2 | 0 | 1 (EC-1) | 0 | 0 | 0 |

**Coverage check:** the completeness test (T3.1) is the one new "boundary" — its EDGE (exempt routes present-but-allowlisted) and NEGATIVE (conditional routes must be mounted; marker identity) cases are covered. T1.1/T2.x are middleware wiring with the matrix as their behavioral proof.

**Verdict:** PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1: T3.1/T3.2 build the app with injected `retriever`+`embedder` stubs so all conditional routes mount + are proven). EC-2/EC-3 fold into T3.1's TDD; EC-4 documented. Plan otherwise sound (6/6 Coverage-Matrix items, blueprint-backed).
