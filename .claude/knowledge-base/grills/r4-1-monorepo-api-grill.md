---
slug: r4-1-monorepo-api
date: 2026-06-04
questions_asked: 4
decisions_resolved: 4 + 4 deferred-to-blueprint = 8
verdict: READY_FOR_PLAN
---

# Grill: R4.1 monorepo + `POST /v1/collections` (post-blueprint)

## Context

Consumes the blueprint at `.claude/knowledge-base/discoveries/blueprints/r4-1-monorepo-api-layout-blueprint.md` which surveyed 4 sources (supavec, mem0, r2r, family theo). Recommendations with ≥2-source convergence were absorbed silently; this grill resolves the 4 open questions the blueprint surfaced.

## Decisões resolvidas

### G1 — Server framework

**Decision:** **Hono via `@hono/zod-openapi` (`OpenAPIHono`)**, same as `@usetheo/theo-memory`.

**Evidence (codebase-first):**
- `theo-memory/package.json` deps: `hono ^4.x`, `@hono/node-server`, `@hono/zod-openapi`, `zod`, `zod-to-json-schema`.
- `theo-memory/src/server/app.ts:9` `import { OpenAPIHono } from '@hono/zod-openapi'`.
- DIP discipline: `CreateServerOptions` injects `Memory`, `AuthVerifier?`, `Tracer?`, `dbProbe?`, `readinessProbe?` (`src/server/app.ts:28-58`).
- Handler-per-verb layout: `src/server/handlers/{forget,health,recall,reflect,remember,scopes}.ts`.
- Middleware: `src/server/auth/middleware.ts`, `src/server/observability/otel-middleware.ts`.
- Error mapping: `src/server/errors.ts:mapDomainErrorToResponse`.
- OpenAPI auto-registration: `src/server/openapi-registration.ts:registerAllPaths`.

**Rationale:** Adopting `theo-memory`'s stack gives:
- (a) **Free OpenAPI schema** for every route (vs. having to write spec manually).
- (b) **Zod validation** integrated with the route definitions.
- (c) **Family consistency** — engineers moving between `@usetheo/memory` and `@usetheo/rag-api` see the same shape.
- (d) **Multi-runtime hedge** — Hono is Web-standards (Node/Bun/Workers/Deno).

**Crucial honest note:** This OVERRIDES the blueprint's "surface to grill" recommendation. The blueprint said "no ≥2-source convergence on Hono"; the user's choice adds `theo-memory` as the **5th source** (and the strongest single-source argument because it's the user's own production code). With `theo-memory` counted, Hono has 2 sources (CLAUDE.md hint + theo-memory implementation) and the convergence rule is satisfied.

### G2 — `apps/api/` vs `packages/api/`

**Decision:** **`packages/api/`** (per supavec convention + family theo "everything is a package").

**Why:** Single ≥1 source disagreement was the blueprint's caveat; user's confirmation of "FAANG-grade community convention" + family-theo's uniform `packages/*` pattern resolves it. `apps/*` directory is **not introduced now**; it can be added later for a frontend without disrupting existing structure.

### G3 — Migration sequencing

**Decision:** **3+ commits incrementais.** Sequence:

1. **Commit 1 — Workspace skeleton.** Add `pnpm-workspace.yaml`, root `package.json` (private workspace root keeping nothing executable), `.npmrc` if needed for pnpm. Delete `package-lock.json` in same commit. Tests don't need to run (no source moved yet).
2. **Commit 2 — Move `src/` → `packages/rag/src/`.** Move everything that constitutes the current `@usetheo/rag` package (including `tests/`, `vitest.*.config.ts`, `tsconfig.*.json`, `drizzle.config.ts`, `docker-compose.yaml`?). Update package.json `exports` paths. Run full test suite — must stay green.
3. **Commit 3 — Scaffold `packages/api/`.** Empty package with `package.json` `@usetheo/rag-api@0.0.0-rc.0`, `tsconfig.json`, `vitest.contract.config.ts` (initially empty), `src/server/app.ts` (empty `OpenAPIHono` factory), `Dockerfile`, depends on `"@usetheo/rag": "workspace:*"`.
4. **Commit 4 — Implement `POST /v1/collections`.** Contract test (RED) + handler (GREEN) + smoke script (`scripts/smoke.sh`).

**Each commit MUST keep the root `npm test` (or `pnpm -r test`) green** OR explicitly add a TODO line in CHANGELOG `[Unreleased]` documenting the deferred test. Per Inquebrável Rule 7.

### G4 — Naming convention

**Decision:** **`@usetheo/rag` (existing) + `@usetheo/rag-api` (new)**. Matches CLAUDE.md L130 expectation. Preserves the published name (no breaking change for consumers of `@usetheo/rag`).

## Decisões absorvidas silenciosamente (≥2-source convergence no blueprint)

- pnpm workspaces (R1).
- Layout `packages/*` only, no `apps/` (R2).
- API server in `packages/api/` (R3).
- `workspace:*` wiring (R4).
- **No Turborepo** in v0 (R5).
- Subpath exports preserved per package (R6).
- `packages/api/Dockerfile` + extend root `docker-compose.yaml` (R8).
- Tests co-located per package (R9).
- tsconfig per package, no TS project references (R10) — but wait: `theo-memory/tsconfig.json:3` USES TS project references (`"references": [{ "path": "./tsconfig.contract.json" }]`). **Override blueprint R10:** allow per-package internal references if the package already uses them; do not create cross-package references in v0.

## Empty corners (registered, deferred)

- **EC-1 — Drizzle config location.** `theo-rag-engine` has `drizzle.config.ts` at root. After move to `packages/rag/`, the config lives at `packages/rag/drizzle.config.ts`. The API package does NOT need its own Drizzle config in v0 (in-memory store per § Endpoint scope below). When persistence lands in R4.1.x-postgres, the `packages/api` will reuse `packages/rag`'s schema via re-export.
- **EC-2 — CI pipeline.** `.github/workflows/*` (if any) must be updated to call `pnpm -r test` instead of `npm test`. NOT in scope for this iteration — register as task in implementation log.
- **EC-3 — Lockfile migration.** `package-lock.json` deleted; `pnpm-lock.yaml` regenerated. Run `pnpm install` after Commit 1.

## Endpoint scope

`POST /v1/collections` returning `201 + { id: 'col_<cuid2>', name: string | null, created_at: ISO }`. In-memory `Map<string, Collection>` store. No DB. No auth. Matches the gate declared in `theo-rag-engine/CLAUDE.md` L130 exactly.

Subsequent slices (out-of-scope this iteration): persist via Drizzle, add auth, add `/documents` `/retrievals` `/answers`.

## Next step

`/to-plan r4-1-monorepo-api`.
