**Version 1.0**

# Plan: R4.1 — Monorepo migration + `@usetheo/rag-api` with `POST /v1/collections`

## Goal

Convert `theo-rag-engine` from single-package to **pnpm workspace monorepo** with two packages: `packages/rag` (current lib, renamed-in-place from `src/`) and `packages/api` (new `@usetheo/rag-api` REST server using Hono + `@hono/zod-openapi`, stack consistent with `theo-memory`). First endpoint: `POST /v1/collections` returning `201 + { id: 'col_<cuid2>', name, created_at }` from an in-memory store, satisfying the gate declared in `CLAUDE.md` L130.

**Measurable success:**

- (a) `pnpm -r typecheck` passes on the workspace.
- (b) `pnpm -r test` passes (lib's existing 53+ integration tests + api's new contract tests).
- (c) `pnpm --filter @usetheo/rag-api smoke` returns 0 (real `curl POST /v1/collections` → HTTP 201 with `id:col_*`).
- (d) `/plan-confidence` on this plan returns verdict `SHIPPABLE_WITH_CAVEATS` or better (M3 v0.1 active).
- (e) Existing public exports of `@usetheo/rag` remain importable with the same surface (no consumer breakage).

## Context

### What exists today

- `theo-rag-engine` is **single-package** (`@usetheo/rag@0.0.0-rc.7`), Node 20+, npm, vitest with 3 configs (contract / integration / e2e), drizzle-orm + pgvector, 15+ subpath exports (`./loaders`, `./chunkers`, `./pipeline`, etc).
- `develop` is **39 commits ahead of origin/develop**, 22 of which are R1.5.x pending `/review` + PR + tag `v0.0.0-rc.8`.
- Discovery blueprint sat at `.claude/knowledge-base/discoveries/blueprints/r4-1-monorepo-api-layout-blueprint.md` covers 4 sources (supavec, mem0, r2r, family theo).
- Grill log at `.claude/knowledge-base/grills/r4-1-monorepo-api-grill.md` resolved 4 open decisions (Hono via theo-memory stack, `@usetheo/rag-api` naming, 3+ incremental commits, `packages/api/` location).

### Evidence motivating the work

- Roadmap entry in `CLAUDE.md` L130: R4.1 = REST API server, gate `curl POST /v1/collections` returns 201 + `id: col_*`.
- User correction (2026-06-04): the API must live inside this monorepo, not a separate repo. Layout must be FAANG-grade community convention, validated by ≥2 sources.
- Blueprint recommendations 1-10 (those with ≥2-source convergence) absorbed directly.
- Empty corners EC-1 (drizzle location), EC-2 (CI updates), EC-3 (lockfile migration) registered in grill.

### Directories affected

- ROOT: `package.json` (becomes workspace root), `pnpm-workspace.yaml` (new), `.npmrc` (new), `package-lock.json` (deleted), `pnpm-lock.yaml` (new).
- `packages/rag/`: receives everything currently at `src/`, `tests/`, `vitest.*.config.ts`, `tsconfig*.json`, `drizzle.config.ts`, `eslint.config.ts`.
- `packages/api/`: scaffolded new — `package.json`, `tsconfig.json`, `vitest.contract.config.ts`, `src/server/`, `src/routes/`, `tests/contract/`, `Dockerfile`, `scripts/smoke.sh`.
- `CHANGELOG.md`: entries in `[Unreleased]` per Inquebrável Rule 6.
- `.claude/knowledge-base/adrs/`: 2 ADRs (monorepo layout + Hono stack).

## ADRs

### D1 — Adopt pnpm workspaces with `packages/*` layout (no Turborepo in v0)

**Decision:** Move from npm single-package to pnpm workspaces. Layout: `packages/*` only (no `apps/`). Do NOT introduce Turborepo or Nx.

**Alternatives considered:**

- (a) **Keep single-package, put API in `src/api/`.** Rejected: violates user direction ("monorepo"). The lib's public exports (15+ subpaths) cohabiting with an executable HTTP server in one package creates an export hygiene problem (consumers of `@usetheo/rag` accidentally pulling in Hono dependencies).
- (b) **Adopt Turborepo for build orchestration.** Rejected: 5 internal theo-family repos use plain pnpm scripts (no turbo / nx). Turborepo's value materializes at ≥4 packages; v0 has 2. YAGNI.
- (c) **Adopt Bun workspaces (supavec's choice).** Rejected: single-source choice; the entire theo family uses pnpm. Mixed package managers across the family is a maintenance tax.

**Rationale:** Family theo (5 repos) + supavec (workspace concept) converge on a workspace manager. Family-theo uniform pnpm choice (5/5) beats single-source Bun choice. Turborepo single-source (1 of 4 external sources) below the ≥2-evidence threshold.

### D2 — Adopt Hono stack identical to `@usetheo/theo-memory`

**Decision:** Use `@hono/zod-openapi` (`OpenAPIHono`) as the server framework. DI factory shape `createApp(options: CreateServerOptions): OpenAPIHono`. Handler-per-verb layout. Optional `Tracer`, `dbProbe`, `readinessProbe` injection per DIP (mirrors theo-memory `src/server/app.ts:28-58`).

**Alternatives considered:**

- (a) **Plain Hono without OpenAPI.** Rejected: the OpenAPI integration is the differentiator — schema is the source of truth for both validation and external docs. theo-memory production code provides the proof of pattern.
- (b) **Express (supavec).** Rejected: legacy, no native Web-standards; family-theo `@usetheo/theo-memory` already chose Hono.
- (c) **FastAPI/Python (mem0, r2r).** Rejected: stack divergence with the existing TS lib `@usetheo/rag`.

**Rationale:** `theo-memory` is the user's own production code using exactly this stack. Adopting it adds the "family consistency" dimension: engineers moving between `@usetheo/memory` and `@usetheo/rag-api` see the same shape. OpenAPI schema auto-generation eliminates a class of doc drift bugs.

## Dependencies

### Existing (already in `theo-rag-engine` root, to migrate to `packages/rag/`)

- `drizzle-orm`, `drizzle-kit`, `pg`, vitest 4 configs, TypeScript 5.4+, eslint, etc. No change.

### New (for `packages/api/`)

- `hono ^4.x` — HTTP framework.
- `@hono/node-server ^1.x` — Node 20+ adapter.
- `@hono/zod-openapi ^0.x` — OpenAPI integration.
- `zod ^3.x` — runtime validation (already used by theo-memory; check if rag has zod transitively).
- `@paralleldrive/cuid2 ^2.x` — id generation (family convention).

### Workspace-level (new)

- `pnpm` (devDependency at root via `packageManager` field) — workspace manager.

### Removed

- `package-lock.json` (replaced by `pnpm-lock.yaml`).

## Phase 1 — Workspace skeleton (Commit 1)

### T1.1 — Add `pnpm-workspace.yaml` and convert root `package.json`

#### Objective

Turn the repo into a pnpm workspace root. After this commit, the source tree still lives at `src/` (not moved yet) but the root package becomes a private workspace orchestrator.

#### Evidence

- Blueprint R1 (pnpm workspaces) backed by family theo + supavec.
- `theo-gen-ui/pnpm-workspace.yaml` format: `packages: ["packages/*"]`.

#### Files to edit

- CREATE `pnpm-workspace.yaml` with `packages: ["packages/*"]`.
- CREATE `.npmrc` with at minimum `engine-strict=true` and `auto-install-peers=true` (pnpm defaults that match family theo).
- EDIT root `package.json`: add `"private": true`, `"packageManager": "pnpm@9.15.0"` (family theo version), add `"workspaces"` array (also for cross-tool compatibility), reduce root `scripts` to delegations: `"test": "pnpm -r test"`, `"typecheck": "pnpm -r typecheck"`, `"build": "pnpm -r build"`, `"lint": "pnpm -r lint"`.
- DELETE `package-lock.json`.

#### Acceptance Criteria

- `pnpm install` at root succeeds and generates `pnpm-lock.yaml`.
- `pnpm -r typecheck` runs (with 0 packages still, succeeds trivially).
- CHANGELOG `[Unreleased]` entry "Added pnpm workspaces foundation" (`### Added`).

### T1.2 — Move source to `packages/rag/`

#### Objective

Move `src/`, `tests/`, `vitest.*.config.ts`, `tsconfig*.json`, `drizzle.config.ts`, `eslint.config.ts`, `CONTRIBUTING.md` (if rag-specific), `Dockerfile` (if rag-specific) into `packages/rag/`. Adjust paths so the existing test suite stays green.

#### Evidence

- Blueprint R3 (API in `packages/api/`, lib in `packages/rag/`) backed by supavec + family theo.
- Existing structure of theo-rag-engine `src/` mirrors what `packages/rag/src/` should look like.

#### Files to edit

- MOVE `src/` → `packages/rag/src/`.
- MOVE `tests/` → `packages/rag/tests/`.
- MOVE `vitest.contract.config.ts`, `vitest.integration.config.ts`, `vitest.e2e.config.ts` → `packages/rag/`.
- MOVE `tsconfig.json`, `tsconfig.build.json`, `tsconfig.contract.json` → `packages/rag/`.
- MOVE `drizzle.config.ts` → `packages/rag/`.
- MOVE `eslint.config.ts` → `packages/rag/`.
- CREATE `packages/rag/package.json`: take existing root `package.json` content (deps, scripts, exports, name `@usetheo/rag`, version, etc).
- EDIT (now-thin) root `package.json`: leave only workspace coordination fields (per T1.1).
- EDIT `packages/rag/package.json` exports: ensure paths still resolve relative to the new package root (`./src/...` not `./packages/rag/src/...`).

#### Acceptance Criteria

- `pnpm --filter @usetheo/rag test` PASSES (all existing tests stay green).
- `pnpm --filter @usetheo/rag typecheck` PASSES.
- `git status` shows the move detected as renames (use `git add -A && git status` to verify).
- CHANGELOG: "Moved `@usetheo/rag` into `packages/rag/` workspace package."

## Phase 2 — Scaffold `packages/api/` (Commit 3)

### T2.1 — Create empty `packages/api/` package

#### Objective

Scaffold `@usetheo/rag-api` with stack identical to `@usetheo/theo-memory` (Hono + `@hono/zod-openapi`), wired to `@usetheo/rag` via `workspace:*`. No endpoints yet.

#### Evidence

- D2 above (Hono stack adoption).
- `theo-memory/src/server/app.ts:9` `import { OpenAPIHono }`.
- Blueprint R4 (`workspace:*` wiring) supavec + mem0.

#### Files to edit

- CREATE `packages/api/package.json`:
  ```
  {
    "name": "@usetheo/rag-api",
    "version": "0.0.0-rc.0",
    "private": true,
    "type": "module",
    "engines": { "node": ">=20.0.0" },
    "scripts": { "test": "vitest run --config vitest.contract.config.ts", "typecheck": "tsc --noEmit", "start": "tsx src/server.ts", "smoke": "bash scripts/smoke.sh" },
    "dependencies": {
      "@hono/node-server": "^1.13.0",
      "@hono/zod-openapi": "^0.16.0",
      "@paralleldrive/cuid2": "^2.2.2",
      "@usetheo/rag": "workspace:*",
      "hono": "^4.6.0",
      "zod": "^3.23.0"
    },
    "devDependencies": { "@types/node": "^20.16.0", "tsx": "^4.19.0", "typescript": "^5.4.0", "vitest": "^2.1.0" }
  }
  ```
- CREATE `packages/api/tsconfig.json` mirroring theo-memory's strict TS config.
- CREATE `packages/api/vitest.contract.config.ts` (initially empty `include: ['tests/contract/**/*.contract.test.ts']`).
- CREATE `packages/api/src/server/app.ts` — empty `createApp(options): OpenAPIHono` factory (no routes yet).
- CREATE `packages/api/src/server.ts` — node-server entrypoint.
- CREATE `packages/api/Dockerfile` (mirrors `theo-memory/Dockerfile` shape; small node:20-alpine image, copies build output, runs node `dist/server.js`).
- CREATE `packages/api/scripts/smoke.sh` skeleton (gates added in Phase 3).

#### Acceptance Criteria

- `pnpm install` resolves `@usetheo/rag` from workspace (verify with `pnpm --filter @usetheo/rag-api ls @usetheo/rag` shows `link:../rag`).
- `pnpm --filter @usetheo/rag-api typecheck` PASS.
- `pnpm --filter @usetheo/rag-api test` PASS (no tests yet).
- CHANGELOG: "Scaffolded `@usetheo/rag-api` workspace package (no endpoints yet)."

## Phase 3 — Implement `POST /v1/collections` (Commit 4)

### T3.1 — Contract test (RED)

#### Objective

Write the failing contract test. Mirror theo-memory test style (handler tests in `__tests__/handlers.test.ts`).

#### Files to edit

- CREATE `packages/api/tests/contract/collections.contract.test.ts` — 4 cases (status 201, id pattern, non-determinism between calls, accepts optional name).

#### Acceptance Criteria

- Test file exists; without route implementation, RED (4 fails).

### T3.2 — Implement handler + wire route (GREEN)

#### Objective

Implement `POST /v1/collections` handler with `@hono/zod-openapi` route definition. In-memory `Map<string, Collection>`. Wire into `createApp`.

#### Files to edit

- CREATE `packages/api/src/server/handlers/collections.ts` — `createCollection` handler + route definition (Zod schemas for request/response).
- CREATE `packages/api/src/server/store/collections-store.ts` — `Map<string, Collection>` wrapper exposing `create(input)` and `get(id)`.
- EDIT `packages/api/src/server/app.ts` — register the route on the `OpenAPIHono`.

#### Acceptance Criteria

- `pnpm --filter @usetheo/rag-api test` PASS (4/4).
- `pnpm --filter @usetheo/rag-api typecheck` PASS.
- CHANGELOG: "Added `POST /v1/collections` returning 201 + `id:col_<cuid2>` (in-memory store)."

### T3.3 — Smoke gate + Dockerfile finalization (REFACTOR + WIRING)

#### Objective

Finalize `scripts/smoke.sh` to verify the gate end-to-end via real `curl`. Validate Dockerfile builds.

#### Files to edit

- EDIT `packages/api/scripts/smoke.sh` — start server, wait for `/v1/healthz`, POST collections, assert 201 + `id:col_`, cleanup.
- ADD `packages/api/src/server/handlers/healthz.ts` — basic health endpoint for the smoke gate (`GET /v1/healthz` → `200 { status: 'ok' }`).
- EDIT `packages/api/src/server/app.ts` — register healthz.

#### Acceptance Criteria

- `pnpm --filter @usetheo/rag-api smoke` exits 0.
- `docker build -t theo-rag-api-test packages/api/` succeeds (no test running, just confirms the image builds — DEFER actual container run to a follow-up slice if pgvector or other infra is needed).

## Coverage Matrix

| # | Gap | Task |
|---|---|---|
| G1 | Monorepo skeleton (pnpm-workspace, root package.json, .npmrc) absent | T1.1 |
| G2 | Existing `src/` not under `packages/rag/` | T1.2 |
| G3 | `packages/api/` not scaffolded | T2.1 |
| G4 | `POST /v1/collections` contract test absent (RED) | T3.1 |
| G5 | Handler + route + store for collections absent (GREEN) | T3.2 |
| G6 | Smoke gate + Dockerfile validation absent | T3.3 |
| G7 | Authentication on POST /v1/collections | Out-of-scope — DEFERRED to R4.1.x-auth slice |
| G8 | Postgres persistence (replace in-memory Map) | Out-of-scope — DEFERRED to R4.1.x-postgres slice |
| G9 | Other endpoints `/documents` `/retrievals` `/answers` | Out-of-scope — one slice per endpoint |
| G10 | `.github/workflows/*.yaml` update for `pnpm -r test` (EC-2) | Out-of-scope — DEFERRED to R4.1.x-ci slice |
| G11 | Turborepo introduction (when workspace ≥4 packages) | Out-of-scope — DEFERRED (deliberate, per D1 + Blueprint R5) |

## Test Plan

### Contract tests (per Inquebrável Rule 7)

`packages/api/tests/contract/collections.contract.test.ts`:

- `test_201_status_and_id_pattern` — POST `/v1/collections` with `{}` returns 201, body.id matches `/^col_[a-z0-9]+$/`.
- `test_two_consecutive_calls_distinct_ids` — proves cuid2 wired (not hard-coded).
- `test_optional_name_is_echoed` — request `{ name: 'foo' }` reflected in response.
- `test_empty_body_still_works` — request without content-type returns 201 with auto-id.

### Regression — existing `@usetheo/rag` tests

After T1.2, `pnpm --filter @usetheo/rag test` must remain GREEN. The 53+ integration tests (per CLAUDE.md status) must not regress.

### Smoke (real HTTP)

`packages/api/scripts/smoke.sh` proves the gate against a running server with real curl. Exit 0 iff HTTP 201 + `id:col_` in body.

### TDD discipline

Each Phase 3 task follows RED → GREEN → REFACTOR. Bug fixes (if any) start with a failing regression test (Inquebrável Rule 7).

## Open Questions

- **OQ-1 — Timing.** This plan modifies 22+ commits-worth of pending R1.5.x work in `develop`. Should migration go on top of R1.5.x (now), OR wait for R1.5.x release (tag `v0.0.0-rc.8`) before starting? See § Pre-implementation gate below.

## Pre-implementation gate

Per `cycle-implement.md` and Inquebrável Rule 4, the user must confirm timing before T1.1 lands. OQ-1 surfaces this. If user approves "now", implementation proceeds immediately on `develop`. If user approves "after R1.5.x release", implementation pauses until `git log --oneline origin/main..origin/main^` shows the rc.8 tag.

## Global DoD

- [ ] `pnpm -r typecheck` PASS at workspace root.
- [ ] `pnpm -r test` PASS (rag's 53+ existing + api's 4 new).
- [ ] `pnpm --filter @usetheo/rag-api smoke` exits 0.
- [ ] `/plan-confidence` on this plan returns ≥ `SHIPPABLE_WITH_CAVEATS`.
- [ ] CHANGELOG `[Unreleased]` populated across 3 commits.
- [ ] 2 ADRs created in `.claude/knowledge-base/adrs/`.
- [ ] Implementation log persisted in `.claude/knowledge-base/implementations/`.

## Cross-references

- Blueprint: `.claude/knowledge-base/discoveries/blueprints/r4-1-monorepo-api-layout-blueprint.md`
- Grill: `.claude/knowledge-base/grills/r4-1-monorepo-api-grill.md`
- Roadmap entry: `theo-rag-engine/CLAUDE.md` L130.
- Reference stack: `theo-memory/src/server/app.ts`, `theo-memory/package.json`.
- Family theo workspace examples: `theo-gen-ui/`, `theokit-tools/theokit/`, `outros/theokit2/`.
- External references (cited in blueprint): `supavec/`, `r2r/`, `mem0/`.
- Unbreakable Rules referenced: Rule 4 (git discipline), Rule 6 (CHANGELOG), Rule 7 (testes), Rule 9 (não reinvente — adoção do stack theo-memory).
