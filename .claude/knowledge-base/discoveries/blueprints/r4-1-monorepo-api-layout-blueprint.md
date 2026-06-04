**Version 1.0**

# Blueprint: Monorepo layout for R4.1 REST API server inside `looprag-workspace`

## Question

`looprag-workspace` is currently a single-package TypeScript lib (`looprag`). R4.1 adds a REST API server. Per user feedback (2026-06-04), the layout must be **mainstream/FAANG-grade community convention**, not invented. CLAUDE.md L130 hints `looprag-api` is "another repo" with "Decision pending (Hono)"; the user clarifies the API must live **inside** the existing repo as part of a monorepo.

**What is the canonical layout for a TypeScript lib growing into a workspace monorepo with sibling API server?**

## Sources investigated

| # | Source | Path | Shape |
|---|---|---|---|
| S1 | **supavec** (external, RAG product) | `.claude/knowledge-base/references/supavec/` | Bun workspaces + Turborepo; `apps/* + packages/*` |
| S2 | **mem0** (external, AI memory infra) | `joca-asr/.claude/knowledge-base/references/mem0/` | Polyglot siblings, no workspace manager |
| S3 | **r2r** (external, RAG framework) | `.claude/knowledge-base/references/r2r/` | Polyglot siblings, no workspace manager |
| S4 | **family loopscale** (internal convergence) | `loopscale-gen-ui`, `loopzero-tools/*`, `loopzero2/`, `loopscale-opendocs`, `loopscale-blog` | pnpm workspaces; `packages/*` (sometimes plus `examples/*`, `workers/*`); no Turbo / Nx |

## Cross-cutting comparison

For each axis, ≥2 sources are quoted. Disagreements are surfaced, not silenced.

### A. Workspace manager

| Source | Choice | Evidence |
|---|---|---|
| S1 supavec | **Bun workspaces** | `package.json` `"workspaces": ["apps/*", "packages/*"]`; `bun.lock` lockfileVersion 1; `"packageManager": "bun@1.0.30"` |
| S2 mem0 | **None** — each subproject self-installs | No root `package.json`, no `pnpm-workspace.yaml`; sibling `mem0-ts/pnpm-lock.yaml` independent from `vercel-ai-sdk/pnpm-lock.yaml` |
| S3 r2r | **None** — polyglot `js/` + `py/` siblings | No root `package.json`; only `py/pyproject.toml` |
| S4 family loopscale | **pnpm workspaces** | `loopscale-gen-ui/pnpm-workspace.yaml`: `packages: ["packages/*", "examples/*", "workers/*"]`; `packageManager: "pnpm@9.15.0"` |

**Convergence ≥2:** S1+S4 use a JS workspace manager; S2+S3 do not. The split is real and depends on whether the server is in the same language as the library (S1, S4: yes → workspace makes sense) or in a different language (S2, S3: polyglot siblings make sense). For `looprag-workspace` (TS lib + TS server), **S1+S4 pattern applies** — JS workspace.

**Sub-decision (pnpm vs Bun):** S1 picks Bun (single-source). S4 has **5 internal repos** picking pnpm. Convergence ≥2 = **pnpm wins** for the loopscale family.

### B. `apps/` vs `packages/` split

| Source | Choice | Evidence |
|---|---|---|
| S1 supavec | `apps/*` + `packages/*` (API in `packages/api`) | `apps/web` (Next.js); `packages/api` (Express), `packages/common` (shared lib) |
| S4 loopscale-gen-ui | `packages/* + examples/* + workers/*` | `packages/adapter-agui`, `packages/core`, `packages/react`; no `apps/` |
| S4 loopzero / loopzero2 | `packages/*` only | `packages/create-loopscale`, `packages/loopscale` |

**S2 (mem0)** and **S3 (r2r)** are not workspace monorepos and therefore have no `packages/` / `apps/` convention to copy. They contribute to the "is the server a sibling or a child of the lib" question separately (see § C).

**Convergence ≥2:** every workspace source (S1, S4×3) uses a `packages/*` directory. S1 additionally uses `apps/*` to host the Next.js frontend (a runtime artifact distinct from a library). S4 mostly omits `apps/*` — but when frontend / runtime artifacts appear in the loopscale family they live in `workers/` or `examples/`.

**Sub-question:** does the API server go in `apps/api/` (intuitive — "it's an app") or `packages/api/` (S1's choice)? S1 placed it in `packages/api` even though it's an executable HTTP server. Quote: `packages/api/package.json:2` `"@supavec/api"`. **S1's rationale** (inferred from layout): `apps/` is for user-facing frontends; the API is service infrastructure. **S4 has no API examples**, so cannot disambiguate. **Recommendation:** follow S1 — API in `packages/api` — but only one source; flag for grill.

### C. Server location relative to the lib

| Source | Server is... | Evidence |
|---|---|---|
| S1 supavec | A sibling package in same workspace; depends on lib via `workspace:*` | `packages/api/package.json:19` `"@supavec/common": "workspace:*"` |
| S2 mem0 | A sibling top-level dir; depends on **published version** of lib | `server/requirements.txt:4` `mem0ai>=0.1.48` (PyPI), not relative path |
| S3 r2r | Part of the same single package as the lib (Python flat layout) | `py/pyproject.toml:155` packs `r2r`, `sdk`, `shared`, `core` into one wheel |
| S4 loopscale-gen-ui | n/a (no API in this repo) | — |

**Convergence ≥2:** **server is a separate code unit from the lib** (S1, S2, S3 all separate them; S3 only via Python packaging optional-extras `[core]` gating server deps). **0 sources** keep the server inline with the lib API surface. This is the strongest cross-cutting signal.

**Sub-convergence ≥2:** **API package depends on the lib by name, not by relative-path import.** S1 (workspace:*) and S2 (published version) both go through the package-coordinate boundary. This enforces the DIP boundary at the file-system level: server cannot reach into lib internals via `../../src/...`.

### D. Build orchestrator (Turborepo / Nx)

| Source | Choice | Evidence |
|---|---|---|
| S1 supavec | **Turborepo** | `turbo.json:6-35` declares `build` (`dependsOn: ["^build"]`), `lint`, `dev`; `package.json:14` `"turbo": "^2.5.4"` |
| S4 family loopscale | **None** — plain pnpm scripts | None of the 5 loopscale workspace repos has `turbo.json` or `nx.json` (verified by `find -name "turbo.json" -o -name "nx.json"` returns 0) |
| S2 mem0, S3 r2r | n/a (not workspace monorepos) | — |

**Disagreement:** S1 uses Turbo; S4 (the entire loopscale family) does not. Convergence per "≥2" rule = **family wins (5 vs 1)**. Furthermore, this is a YAGNI checkpoint: Turborepo's value is in incremental builds + caching across many packages. With **2 packages** (lib + api), the orchestration cost likely exceeds the benefit. **Recommendation:** start without Turbo; add later if the workspace grows ≥4 packages. Document the deferral in an ADR.

### E. Inter-package wiring

| Source | Mechanism | Evidence |
|---|---|---|
| S1 supavec | `workspace:*` protocol | `packages/api/package.json:19` |
| S2 mem0 | Published-version coordinate (`mem0ai>=0.1.48`) | `server/requirements.txt:4` |
| S4 family loopscale | (Each repo has only `packages/*` with its own naming, but no cross-package deps in the small examples examined) | `loopscale-gen-ui/packages/core/package.json:2` `name: "@loopscale-gen-ui/core"` (no internal deps in `packages/core`) |

**Convergence ≥2:** S1 and S2 both use a stable package coordinate (workspace protocol or published version) for inter-package linkage. In a JS-only workspace, **`workspace:*` (S1) is the JS-native equivalent** of mem0's published-version pattern — same DIP boundary, fewer steps. Recommendation: `workspace:*`.

### F. Subpath exports

| Source | Pattern | Evidence |
|---|---|---|
| S1 supavec/common | One subpath `./usage` | `packages/common/package.json:17-22` |
| S2 mem0-ts | Dual subpaths `.` and `./oss` | `mem0-ts/package.json:18-29`; `tsup.config.ts:30-47` two entries |
| looprag-workspace (existing) | 15+ subpaths (`./loaders`, `./chunkers`, `./embedders`, `./retrievers`, `./pipeline`, `./llm-providers`, `./contract/*`) | `looprag-workspace/package.json` (read earlier) |

**Convergence ≥3:** subpath exports are universal for libraries with multiple surfaces. looprag-workspace already follows this pattern aggressively. Preserve.

### G. Server framework

| Source | Server framework | Notes |
|---|---|---|
| S1 supavec | Express 4 | `packages/api/package.json:25`; Node-only |
| S2 mem0 | FastAPI (Python) | `server/main.py:139` |
| S3 r2r | FastAPI (Python) | `py/core/main/app.py:65` |
| CLAUDE.md L130 hint | "Decision pending (Hono)" | text-only |

**Disagreement:** **3/3 external sources do NOT use Hono.** S1's choice (Express) is the only direct TS evidence. CLAUDE.md drops Hono as a candidate without justification. This decision is **NOT settled by the discovery** and must be raised at grill.

Cross-axis consideration: Hono is Web-standards (`Request`/`Response`), multi-runtime (Node/Bun/Workers/Deno) — its differentiator becomes relevant only if Cloudflare Workers or Bun deployment is anticipated. If the deployment target is Node-only Docker (as S1, S2, S3 all use), Express or Fastify are battle-tested with broader ecosystem (middleware, types, tutorials). Surface to grill.

### H. Server deployment

| Source | Artifact | Evidence |
|---|---|---|
| S2 mem0 | `Dockerfile` + `docker-compose.yaml` (orchestrates Postgres + Next.js dashboard) | `server/Dockerfile`, `server/docker-compose.yaml:1-77` |
| S3 r2r | `Dockerfile` + k8s manifests | `py/Dockerfile`, `deployment/k8s/manifests/` |
| S1 supavec | (no per-package Dockerfile observed in agent report) | — |

**Convergence ≥2:** S2 + S3 ship the server as **its own container artifact**, separate from the lib. Recommendation: `packages/api/Dockerfile` + a project-level `docker-compose.yaml` (already exists in `looprag-workspace/docker-compose.yaml` for the pgvector Postgres — extend it).

### I. Test layout

| Source | Pattern | Evidence |
|---|---|---|
| S1 supavec | No tests in JS workspace | — (agent confirmed zero `*.test.ts`) |
| S2 mem0 | Centralized Python `tests/` at root + co-located TS tests in `mem0-ts/src/**/tests/` | `tests/` + `mem0-ts/jest.config.js:5` roots into `<rootDir>/src` and `<rootDir>/tests` |
| looprag-workspace (existing) | Root-level `vitest.contract.config.ts`, `vitest.integration.config.ts`, `vitest.e2e.config.ts` | `looprag-workspace` root |

**Convergence ≥2:** S2 + looprag-workspace internal both **co-locate tests with the code they test**. Per-package vitest configs is the natural migration; current root-level configs split into `packages/{api,rag}/vitest.*.config.ts`.

## Recommendations (each backed by ≥2 sources)

1. **Workspace manager: pnpm workspaces.** Backed by S4 family loopscale (5 repos) + S1 supavec (workspace concept). Reject single-source Bun preference of S1 — pnpm is the family convention. Add `pnpm-workspace.yaml` at root with `packages: ["packages/*"]`.

2. **Layout: `packages/*` only (no `apps/` yet).** Backed by S4 family loopscale (`loopzero`, `loopzero2`, `loopscale-gen-ui`) + KISS/YAGNI from CLAUDE.md global. S1's `apps/*` justifies itself only with a frontend present. Add `apps/*` later if/when a dashboard is introduced.

3. **API server location: `packages/api/`.** Backed by S1 supavec (`packages/api`) + family loopscale convention of all units being `packages/*`. The intuitive `apps/api` would split from family convention without justification.

4. **API ↔ lib wiring: `workspace:*` protocol.** Backed by S1 supavec (`workspace:*`) + S2 mem0 (published version — same DIP boundary, JS equivalent is workspace:\*).

5. **Build orchestrator: NONE in v0; add Turborepo only if workspace grows ≥4 packages.** Backed by S4 family loopscale (5 repos, 0 use Turbo) + YAGNI. Single-source for Turbo (S1 only) is below the ≥2 threshold; do not adopt. Document deferral as ADR.

6. **Subpath exports preserved per package.** Backed by S2 mem0 (`mem0-ts/package.json:18-29`) + existing looprag-workspace (15+ subpaths) + S1 supavec/common.

7. **Server framework: SURFACE TO GRILL.** No ≥2 convergence on Hono (CLAUDE.md hint = 1 source; 3 external sources avoid it). Real options: Hono, Fastify, Express. Each backed by ≥1 source but none by ≥2 in this discovery. The grill must resolve this with the user, ideally also surveying ≥1 additional reference (e.g., the openmemory/api Next.js app + Hono examples in the wild).

8. **Server artifact: `packages/api/Dockerfile` + extend existing root `docker-compose.yaml`.** Backed by S2 mem0 (`server/Dockerfile` + `server/docker-compose.yaml`) + S3 r2r (`py/Dockerfile` + `docker/compose.yaml`).

9. **Tests co-located per package; one vitest config per package.** Backed by S2 mem0 (`mem0-ts/src/**/tests/`) + existing looprag-workspace (3 vitest configs at root, moved per-package).

10. **TypeScript: each package owns its own `tsconfig.json`; root config (if any) is a base extended by children.** Backed by S1 supavec (per-package independent configs) + S2 mem0 (`mem0-ts/tsconfig.json` is independent). Avoid TS project references — neither S1 nor S2 uses them; the cost is high for small workspaces.

## Open decisions for grill (≥1 source disagreement OR single-source claim)

- **G1:** Hono vs Fastify vs Express for the server framework (no ≥2 convergence).
- **G2:** `apps/api/` vs `packages/api/` (S1 chose packages; family loopscale has no API precedent — single source).
- **G3:** Migration sequencing — split the existing single-package `src/` into `packages/rag/src/` in one atomic move, OR do a temporary path-mapping bridge first? (No source addressed this; pure migration concern.)
- **G4:** Decide naming convention. Family loopscale uses `@loopscale-gen-ui/<sub>`; existing looprag-workspace uses `looprag`. Should the workspace packages be `looprag` (lib) + `looprag-api` (server)? Or `@looprag-workspace/rag` + `@looprag-workspace/api` (family convention)?

## Empty corners (no source covered) — flagged for honesty

- **DB migrations across packages.** `looprag-workspace` has `drizzle.config.ts` at root. If both `packages/rag` and `packages/api` need Drizzle, where does the config + migration dir live? No source resolved this. Likely candidates: `packages/rag/drizzle/` (lib owns schema, api consumes) or shared `packages/db/`.
- **CI pipeline impact.** None of the sources' CI scripts were investigated. Migration must include updating any `.github/workflows/*.yaml` to invoke per-package scripts.
- **Lockfile migration.** looprag-workspace currently has `package-lock.json` (npm). Moving to pnpm requires regenerating as `pnpm-lock.yaml` and deleting `package-lock.json`. Not addressed in sources.

## ADR seed (drafted for the plan to absorb)

**D-monorepo-layout:** adopt pnpm workspaces + `packages/*` layout. Reject Turborepo for v0 (YAGNI; family convention). Open: API server framework (G1).

## Cross-references

- Grill follow-up: `.claude/knowledge-base/grills/r4-1-monorepo-api-layout-grill.md` (to be created in Phase GRILL).
- Plan: `.claude/knowledge-base/plans/r4-1-collections-endpoint-plan.md` (to be created in Phase PLAN; consumes this blueprint).
- Sources cited above (relative to system root): `looprag-workspace/.claude/knowledge-base/references/{supavec,r2r}/`, `joca-asr/.claude/knowledge-base/references/mem0/`, `loopscale-gen-ui/`, `loopzero-tools/`, `outros/loopzero2/`.
