# Implementation summary — r4-api-openapi-public

- **Slug:** r4-api-openapi-public
- **Date:** 2026-06-20
- **Branch:** develop
- **Plan:** `.claude/knowledge-base/plans/r4-api-openapi-public-plan.md` (verdict SHIPPABLE 100.0)
- **Blueprint:** `.claude/knowledge-base/discoveries/blueprints/r4-api-openapi-public-blueprint.md`
- **Commits:** `dcf5ee2` (feature), `028a58d` (cq audit), + this review-fix commit (documents.routes.ts extraction + ADR/backlog/summary)

## What shipped

Complete public OpenAPI contract at `GET /v1/openapi.json`: the 33 domain routes across 8 handlers were registered in the OpenAPI registry via `createRoute(...)` + `app.openAPIRegistry.registerPath(...)` (register-only, ADR D1 — handlers stay plain `app.get/post`, zero behavior/status-code/error-shape change). A `bearerAuth` security scheme is documented; all protected `/v1/*` routes carry `security: [{ bearerAuth: [] }]`; `/v1/healthz` stays auth-exempt. The spec now lists **36 operations** across 24 path keys.

## Wiring triad (per task)

| Task | Caller (registerPath reaches createApp) | Integration/contract test | Runtime observable |
|---|---|---|---|
| T0.1 security scheme | `app.ts` registerComponent | openapi.contract.test scheme assertion | `components.securitySchemes.bearerAuth` in spec |
| T1.1 collections (5) | `registerCollectionsRoutes` loop | it.each rows | 5 paths in spec |
| T2.1 documents (10) | `registerDocumentsRoutes` loop (defs in `documents.routes.ts`) | it.each rows | 10 paths in spec |
| T2.2 documents-content (3) | `registerDocumentsContentRoutes` loop | it.each rows | 3 paths in spec |
| T3.1 retrievals (1) + answers (1) | **unconditional** loop in `app.ts` (ADR 0004) | it.each rows | 2 paths in spec regardless of deps |
| T4.1 webhooks (6) | `registerWebhookRoutes` loop | it.each rows | 6 paths in spec |
| T5.1 api_keys (3) + members (4) | respective register loops | it.each rows | 7 paths in spec |
| T6.1 all-routes test | n/a | `openapi.contract.test.ts` it.each over 36 routes + security + count | 80 contract tests green |

## Verification

- `pnpm -r typecheck` — PASS
- `pnpm --filter @usetheo/rag-api lint` — PASS (0 warnings; tests covered via `eslint.tests.config.ts`)
- `pnpm --filter @usetheo/rag-api test` — 531 passed | 3 todo (47 files); 74×422 bespoke error contracts intact (no request validator mounted → no 422→400 regression)
- `GET /v1/openapi.json` (via `createApp({})`) — 36 operations, `/v1/retrievals` + `/v1/answers` present, healthz auth-exempt, bearerAuth scheme present

## Review outcome + divergences (ADR 0004)

`/review` spawned 6 agents (architecture, tests, wiring, cross-validation, domain-api-design, domain-testing). Verdict **READY_TO_MERGE** with documented caveats:

1. **F-xval-1 (HIGH → waived):** `documents.ts` is 685 LoC (>500 DoD). The slice's *new* content was extracted to `documents.routes.ts` (79 LoC, within budget) — the plan's named remedy. The residual overflow is **pre-existing** (file was 681 LoC at baseline; slice added 1 import line) and reducing it requires refactoring untouched handlers, contradicting the slice's "handlers unchanged" invariant + the goal's "sem re-trabalho". **Waived by project owner**; tracked as backlog `r-api-documents-ts-srp-split`. See ADR 0004.
2. **F-xval-2 / F-arch-2 (MEDIUM):** retrievals/answers route defs register unconditionally in `app.ts` (not inside their conditionally-invoked register fns) so the public spec is deps-independent. Accepted; ADR 0004.
3. **F-arch-1 (MEDIUM):** `bearerAuth` tuple + error-envelope schema duplicated across handlers. Deferred to backlog `r-api-openapi-shared-helpers` (Rule-of-3; documentation-only; low risk).
4. **F-dom (LOW):** `X-Total-Count` header + `mode`/`strategy` enum not in spec — documentation-fidelity nits, register-only permits under-documentation.

Report: `.claude/knowledge-base/reviews/r4-api-openapi-public-review-2026-06-20.md`.
