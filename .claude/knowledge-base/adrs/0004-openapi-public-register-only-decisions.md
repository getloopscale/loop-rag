# ADR 0004 — r4-api-openapi-public: register-only divergences + pre-existing documents.ts size waiver

- **Status:** Accepted
- **Date:** 2026-06-20
- **Deciders:** project owner (explicit bypass authorization during `/review`)
- **Context source:** `/review` of `r4-api-openapi-public` — cross-validation finding **F-xval-1** (HIGH, file-size DoD) + **F-xval-2** / architecture **F-arch-2** (MEDIUM, registration locus divergence).

## Context

The `r4-api-openapi-public` slice registers the 33 missing `/v1` routes across 8 handlers in the OpenAPI registry (`createRoute` + `app.openAPIRegistry.registerPath`) so `GET /v1/openapi.json` documents the complete public contract (36 operations) with a `bearerAuth` security scheme. Per ADR D1 the handlers stay plain `app.get/post` (register-only — `app.openapi` on `@hono/zod-openapi@0.18.4` does not runtime-validate responses but mounts request validators that would turn the 74 existing 422 assertions into 400). The slice is purely additive: no handler behavior, status code, or error envelope changed.

Two points surfaced in `/review` that this ADR resolves as documented decisions:

### 1. `documents.ts` file-size DoD (F-xval-1, HIGH)

Plan T2.1 / Global DoD declared the acceptance criterion **"`documents.ts` (or extracted `documents.routes.ts`) ≤ 500 lines per file"**. After the slice, the plan's named remedy was applied: the 10 documents `createRoute` defs were extracted to `packages/api/src/server/handlers/documents.routes.ts` (79 LoC, within budget). `documents.ts` nonetheless remains **685 LoC** — but the file was already **681 LoC at baseline** (the slice added a single import line). The residual overflow is **100% pre-existing handler code**, unrelated to the OpenAPI documentation work, and reducing it requires refactoring handlers this slice explicitly must not touch ("handlers unchanged" invariant + the goal's "sem re-trabalho" constraint). The `documents.ts` SRP overflow is already tracked as a separate architecture-audit concern.

### 2. Unconditional registration of retrievals/answers route defs (F-xval-2 / F-arch-2, MEDIUM)

The plan's idiom registers each handler's route defs *inside* its `registerXRoutes` function. `registerRetrievalsRoutes` / `registerAnswersRoutes`, however, are invoked *conditionally* in `createApp` (only when an embedder/pipeline is configured). Registering their route defs inside those functions would drop `/v1/retrievals` and `/v1/answers` from the public spec whenever those deps are absent — including under `createApp({})`, the exact harness the plan's acceptance criterion ("≥36 paths") uses. The implementation therefore exports `retrievalsRouteDefs` / `answersRouteDefs` and registers them **unconditionally** in `app.ts`, while the live handlers stay conditionally mounted.

## Decision

1. **Waive the residual `documents.ts` ≤ 500 LoC criterion for this slice.** The slice's *new* content lives in `documents.routes.ts` (79 LoC, within budget); the residual overflow is pre-existing debt, out of scope for an additive OpenAPI-documentation slice. Tracked in `knowledge-base/backlog.md` as `r-api-documents-ts-srp-split`.
2. **Accept the unconditional-registration divergence.** The OpenAPI contract MUST NOT depend on runtime deps; documenting `/v1/retrievals` and `/v1/answers` regardless of embedder/pipeline configuration is the correct behavior. The live handlers remain conditionally mounted.

## Rationale

- **Honesty over false green (CLAUDE.md §3).** The file-size criterion is real and was not silently marked done; it is explicitly waived with the pre-existing-debt reason recorded and a backlog item opened.
- **YAGNI / sem re-trabalho.** Refactoring untouched handlers to satisfy a criterion inherited from a pre-existing overflow would expand the slice scope, risk the no-behavior-change invariant, and contradict the goal's explicit constraint.
- **The contract is deps-independent.** A public API spec describes the API; it must not vanish routes because an optional runtime dependency is unset. The unconditional registration is more correct than the plan's per-handler idiom for these two routes.

## Alternatives considered

1. **Refactor `documents.ts` to ≤ 500 now** — REJECTED: out-of-scope rework on pre-existing handlers; contradicts "handlers unchanged" + "sem re-trabalho"; deferred to the backlog item instead.
2. **Register retrievals/answers inside their conditional register fns** — REJECTED: drops the two headline RAG routes from the public spec when embedder/pipeline absent (fails the ≥36-paths criterion under `createApp({})`).
3. **Make every handler export its route defs and register all in one composition-root loop** — DEFERRED: a cleaner uniform locus (F-arch-2 recommendation) but a larger refactor than the slice warrants; recorded as a future-consistency note in the backlog.

## Consequences

- `documents.ts` stays at 685 LoC until `r-api-documents-ts-srp-split` lands; `documents.routes.ts` carries the OpenAPI content within budget.
- Two registration loci coexist (in-handler for 6 domains; composition-root for retrievals/answers). A future conditionally-mounted handler must register its spec defs in `app.ts`, not inside its conditional register fn — noted in the backlog.
- The public spec is complete (36 operations) and deps-independent.
