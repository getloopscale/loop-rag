---
slug: r5-api-server-structure-reorg
created_at: 2026-06-19
goal: Dissolve api/server lib/ + _internal/ into named concern folders and break the worker type cycle, with zero runtime behavior change.
---

# Plan: API Server Structural Reorganization (behavior-preserving)

> **Version 1.1** — Relocate the 18 misplaced files in `packages/api/src/server/lib/` (generic catch-all, cohesion 2/5) and `packages/api/src/server/_internal/` (server-root dumping ground, cohesion 3/5) into named concern folders (`webhooks/`, `providers/`, `queue/`, `ingest/`, `persistence/`, `shared/`), consolidate Hono middleware under `middleware/`, and extract two worker types to `worker-types.ts` to break the type-level import cycle. Implements steps 1–13 (all `behavior_change: none`) of `architect-output/codebase-architect-report.md §9`, resolving findings M1, M2, L1, L2, L3. Excludes H1 (Transactional Outbox — separate slice `r6-api-webhook-outbox`). The existing 35-file api test suite + a zero-residual import grep + `madge --circular` are the safety net.

## Goal

> Enable api-server maintainers to locate every server-plumbing module by concern so that `api/server/lib/` and `api/server/_internal/` no longer exist and no module imports them, measured by `pnpm --filter @usetheo/rag-api test` staying green AND `npx madge --circular --extensions ts packages/api/src` returning 0 cycles AND the zero-residual import grep (DoD §10) returning nothing.

## Context

The 2026-06-19 architecture audit (`architect-output/codebase-architect-report.md`, overall 87/100, verdict KEEP) found the codebase architecturally sound but with two MEDIUM cohesion smells localized to the api server's plumbing: `api/server/lib/` is the exact `lib/`/`utils/` accumulation anti-pattern named in `rules/architecture.md §6` (9 unrelated files, cohesion 2/5), and `api/server/_internal/` has degraded into a server-root dumping ground that buries a cohesive ~520-LOC webhook subsystem alongside provider-selection and error mapping (M2). Three LOW findings ride along: middleware split across two non-adjacent dirs (L1), a type-only worker↔stage-executor cycle (L2, the single `madge` cycle), and a checkpoints store lacking its paired Repository port (L3). The audit's §9 prescribes a 13-step behavior-preserving migration as one PR, explicitly fencing the behavioral Outbox work (H1) into its own cycle.

This plan implements only the behavior-preserving steps. No public HTTP contract, no schema, no runtime code path changes — every change is a file move + import-specifier rewrite, or a pure type extraction.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/worker.ts` | 539 | `40c360b` (2026-06-17) | pg-boss async ingest worker; defines `PipelineCtx` (l.109) + `ExecuteStageFn` (l.128); dynamic-imports `buildDefaultStageExecutor` (l.504) | Public worker boot behavior unchanged; dynamic import still resolves |
| `packages/api/src/worker-stage-executor.ts` | 222 | `4c25b8c` (2026-06-13) | builds default stage executor; `import type {ExecuteStageFn,PipelineCtx}` from `./worker.js` (l.38) | Same exported `buildDefaultStageExecutor` signature |
| `packages/api/src/server.ts` | 179 | `ce4542b` (2026-06-17) | server entrypoint; wires webhook delivery worker, graceful-drain, queue | Boot wiring unchanged |
| `packages/api/src/server/app.ts` | 335 | `ac78411` (2026-06-17) | composition root; imports url-safety, embedder/llm selection, auth middleware | Same `createApp` behavior |
| `packages/api/src/server/lib/file-to-text.ts` | 63 | `2d54d9b` (2026-06-10) | file→text conversion for ingest | Same exported fn; importers: documents.ts, documents-content.ts |
| `packages/api/src/server/lib/graceful-drain.ts` | 70 | `41bc90a` (2026-06-06) | SIGTERM drain lifecycle | Same exports; importers: server.ts, worker.ts, worker-stage-executor.ts |
| `packages/api/src/server/lib/ingest-state-machine.ts` | 115 | `2d54d9b` (2026-06-10) | ingest FSM transitions | Same exports; 6 prod importers (handlers + stores + worker) |
| `packages/api/src/server/lib/parse-limit.ts` | 16 | `1177561` (2026-06-10) | query `limit` param parser | Same export; importers: webhooks.ts, chunks.ts |
| `packages/api/src/server/lib/pg-errors.ts` | 86 | `378a026` (2026-06-06) | PG error introspection (api copy; I1 twin of core) | Same exports; importer: documents.ts |
| `packages/api/src/server/lib/queue.ts` | 132 | `7a8db99` (2026-06-08) | pg-boss wrapper | Same exports; 5 prod importers (server.ts, helpers, documents*, webhook-enqueuer, worker.ts) |
| `packages/api/src/server/lib/sha256-hash.ts` | 18 | `a2987f5` (2026-06-05) | sha256 helper | Same export; importer: documents.ts |
| `packages/api/src/server/lib/token-bucket.ts` | 107 | `41bc90a` (2026-06-06) | token-bucket FSM; consumed ONLY by worker.ts + worker-stage-executor.ts (NOT rate-limit) | Same exports; importers: worker.ts, worker-stage-executor.ts |
| `packages/api/src/server/lib/url-safety.ts` | 203 | `394ab77` (2026-06-16) | SSRF guard for outbound URLs | Same exports; importers: app.ts, documents.ts, webhook-delivery-worker.ts |
| `packages/api/src/server/_internal/embedder-selection.ts` | 36 | `647bba4` (2026-06-11) | embedder selection wiring | Same export; importers: app.ts, worker-stage-executor.ts |
| `packages/api/src/server/_internal/handler-errors.ts` | 48 | `4d467cb` (2026-06-07) | HTTP error mapping for handlers | Same exports; 5 handler importers + helpers.ts |
| `packages/api/src/server/_internal/llm-provider-selection.ts` | 38 | `c6fb1cf` (2026-06-07) | llm provider selection wiring | Same export; importer: app.ts |
| `packages/api/src/server/_internal/webhook-delivery-worker.ts` | 207 | `4c25b8c` (2026-06-13) | webhook delivery pg-boss worker | Same exports; importer: server.ts |
| `packages/api/src/server/_internal/webhook-delivery-writer.ts` | 83 | `40c360b` (2026-06-17) | persists delivery rows | Same exports; importer: webhook-enqueuer.ts (transitive) |
| `packages/api/src/server/_internal/webhook-enqueuer.ts` | 82 | `40c360b` (2026-06-17) | records + enqueues webhook delivery | Same exports; importer: collections.ts |
| `packages/api/src/server/_internal/webhook-sender.ts` | 63 | `5ce5bf0` (2026-06-08) | HTTP POST sender | Same exports; importers: server.ts, webhook-delivery-worker.ts |
| `packages/api/src/server/_internal/webhook-signing.ts` | 88 | `6e7eef7` (2026-06-08) | HMAC signing | Same exports; importers: server.ts, webhook-delivery-worker.ts |
| `packages/api/src/server/auth/middleware.ts` | 118 | (auth slice) | bearer-auth Hono middleware + `getPrincipal` | Same exports; 10 handler importers + app.ts |
| `packages/api/src/server/store/checkpoints-store-pg.ts` | 128 | (worker slice) | PG checkpoints adapter; no paired interface (L3) | Same class + methods |
| `packages/api/src/server/store/checkpoints-store.ts` (NEW) | 0 | — | (L3: extract `CheckpointsRepository` interface) | — |
| `packages/api/src/worker-types.ts` (NEW) | 0 | — | (L2: home for `PipelineCtx` + `ExecuteStageFn`) | — |

> Each moved `*.ts` has a co-located `*.test.ts` (where present) that moves with it; vitest discovers them via `src/**/*.test.ts` (`vitest.contract.config.ts:8`), so any sub-folder under `src/` keeps tests discoverable.

### Current callers / dependents

(Full importer map captured via `grep -rln '<basename>.js' packages/api/src`.)

- **`PipelineCtx` / `ExecuteStageFn`** (`worker.ts:109,128`): production callers `worker-stage-executor.ts:38` (type-only), `worker.ts` itself; tests `worker-stage-executor.test.ts`, `worker.test.ts`. External: no.
- **`auth/middleware.ts` exports** (`bearerAuth`, `getPrincipal`): 10 production handlers (`webhooks,retrievals,chunks,collections,documents-content,members,api-keys,documents,answers` + `app.ts`); test `auth/middleware.test.ts`. External: no.
- **`_internal/handler-errors.ts`**: handlers `retrievals,webhooks,answers,members,api-keys` + `handlers/_internal/helpers.ts`. External: no.
- **`lib/queue.ts`**: `server.ts`, `webhook-enqueuer.ts`, `helpers.ts`, `documents-content.ts`, `documents.ts`, `worker.ts`. External: no.
- **`lib/url-safety.ts`**: `app.ts`, `documents.ts`, `webhook-delivery-worker.ts`. External: no.
- **`lib/ingest-state-machine.ts`**: `helpers.ts`, `checkpoints-store-pg.ts`, `documents.ts`, `documents-store.ts`, `documents-store-pg.ts`, `worker.ts`. External: no.
- **`checkpoints-store-pg.ts`** (L3): sole consumer `worker.ts` (application layer). External: no.

All citations resolve via `grep`. No symbol modified by this plan is part of a published cross-repo API — `@usetheo/rag-api` is `"private": true` (`packages/api/package.json`).

### Domain glossary

- **concern folder** — a directory named for a single responsibility (e.g., `webhooks/`), the opposite of a `lib/`/`utils/` catch-all (`rules/architecture.md §6`).
- **wiring / composition root** — `app.ts` (`createApp`) where concrete adapters are injected into ports (`architecture.md §1`).
- **type-level cycle** — an import cycle carrying no runtime edge because both directions are `import type` (erased) and/or dynamic `import()` (deferred); flagged by `madge` but harmless (L2).
- **ports & adapters** — `store/*-store.ts` interface + `store/*-store-pg.ts` PG adapter pair; handlers depend on the port only.
- **zero-residual grep** — a CI-style assertion that no `.ts` file still imports a relocated path; the proof the rewire is complete.

### Architecture boundaries affected

Per `rules/architecture.md`: this plan changes **folder layout only**, never dependency direction. `§1` (inner layers never import outer) and `§2` (DIP at persistence boundary) are unaffected — handlers still import only `import type` ports; all pg/drizzle access stays in adapters. `§6` (no generic `lib/`/`_internal` accumulation) is the rule this plan brings the api server into compliance with. `§5` (package-by-feature vs by-layer): the moves push api/server toward package-by-concern, matching the core package's existing shape. L2 removes the one `madge` cycle, tightening `§1` cycle-freedom.

## Prior Art & Related Work

- **Internal audit**: `architect-output/codebase-architect-report.md §4` (findings M1/M2/L1/L2/L3), `§8` (proposed folder structure), `§9` (15-step migration plan), `§10` (validation checklist); the present plan implements §9 steps 1–13.
- **Project rule**: `rules/architecture.md §6` names `lib`/`utils`/`helpers`/`common`/`misc`/`shared` as accumulation anti-patterns — the direct authority for M1/M2.
- **Existing repo convention**: `packages/core/src/domain/*` modules already follow the `impl + types + _internal` per-concern shape this plan brings to api/server (cited in audit §3 as the model). `packages/api/src/server/store/*-store.ts` + `*-store-pg.ts` is the port/adapter convention L3 extends to checkpoints.
- **Test discovery**: `packages/api/vitest.contract.config.ts:8` (`src/**/*.test.ts`) confirms co-located tests survive any sub-folder move.

## Dependencies

No new runtime or dev dependencies — a pure file-relocation + import-rewrite slice. It reuses only what `@usetheo/rag-api` already declares (`packages/api/package.json`): `hono`, `@hono/node-server`, `@hono/zod-openapi`, `drizzle-orm`, `pg`, `pg-boss`, `zod`, `@paralleldrive/cuid2`, `@usetheo/rag` (workspace). No CVE surface changes because no manifest changes (Rule 9 — no reinvented tooling; no new lib).

| Dependency | Version (already pinned) | New? | Rationale |
|---|---|---|---|
| (none added) | — | no | Behavior-preserving reorg; manifest untouched |

## Objective

- [ ] `packages/api/src/server/lib/` no longer exists (all 9 files relocated by concern).
- [ ] `packages/api/src/server/_internal/` no longer exists (all 8 files relocated by concern).
- [ ] `worker-types.ts` owns `PipelineCtx` + `ExecuteStageFn`; `madge --circular --extensions ts packages/api/src` = 0 cycles.
- [ ] Hono auth middleware discoverable under `server/middleware/`.
- [ ] `checkpoints-store.ts` (`CheckpointsRepository` interface) exists and is implemented by `checkpoints-store-pg.ts` (L3).
- [ ] Zero-residual grep (DoD §10) returns nothing; `handlers/_internal/helpers.ts` untouched.
- [ ] Full api test suite (contract + integration) green; `pnpm -r typecheck` + lint clean.

## ADRs

### D1 — `token-bucket.ts` → `server/shared/`, NOT `server/middleware/`

- Decision: relocate `token-bucket.ts` to `server/shared/` rather than `server/middleware/` as the audit §8 table suggested.
- Rationale: the audit's premise ("rate-limit uses token-bucket") is factually wrong — `grep` shows `rate-limit.ts` imports only `hono` (`middleware/rate-limit.ts:7`) and the *only* consumers of `token-bucket` are `worker.ts` + `worker-stage-executor.ts`. Placing it under `middleware/` would manufacture a worker→middleware dependency for a module middleware does not use, violating `architecture.md §3` (module cohesion). `shared/` (genuinely cross-cutting primitives) is the honest home, same rationale as `sha256-hash`/`parse-limit`.
- Alternatives considered: (a) `middleware/` as the report said — rejected, creates false dependency; (b) a new `server/ratelimit/` — rejected, token-bucket is a generic primitive, not rate-limit-specific, and rate-limit uses a sliding-window counter instead.
- Consequences: `shared/` holds 4 primitives (sha256-hash, parse-limit, handler-errors, token-bucket). `middleware/` holds exactly the two Hono middlewares (rate-limit, auth).

### D2 — Use `git mv` + a single atomic rewire pass; `behavior_change: none` for every move

- Decision: each file relocation is `git mv` (preserves history) followed by rewiring all importer specifiers; no re-export shims left behind (audit step 12).
- Rationale: shims would leave the old paths importable, defeating the zero-residual grep gate and re-introducing the smell. The existing test suite + typecheck + `madge` prove behavior preservation after rewire (`architecture.md` cycle-freedom; `testing.md` suite-as-safety-net).
- Alternatives considered: (a) leave re-export shims for one release — rejected, contradicts step 12 and keeps `lib/` alive; (b) codemod tool — rejected, 18 files / ~50 import sites is hand-tractable and a codemod is a new dependency (Rule 9 / YAGNI).
- Consequences: one PR touches ~25 files (18 moved + ~50 import-site edits across importers); reviewable as a single mechanical diff.

### D3 — Include L3 (checkpoints Repository interface) as a pure additive extraction

- Decision: add `checkpoints-store.ts` declaring `CheckpointsRepository` and have `checkpoints-store-pg.ts` `implements` it; rewire `worker.ts` to depend on the `import type` interface.
- Rationale: the goal mandates all report points; L3 is pure-additive (no behavior change) and restores the port/adapter symmetry every other store already has (`architecture.md §2` DIP consistency). The audit tags it "optional, low value" — honest, but cheap and consistency-improving.
- Alternatives considered: skip L3 (audit says optional) — rejected, the goal requires all points resolved; deferring would leave one finding open.
- Consequences: worker depends on a port, not a concrete; +1 small interface file.

### D4 — `handlers/_internal/helpers.ts` is OUT OF SCOPE and must remain

- Decision: do not touch the feature-scoped `handlers/_internal/` directory.
- Rationale: audit §8 explicitly fences it out — it serves a single parent (`handlers/`), the legitimate `_internal` use, unlike the server-root `_internal/`. Removing it would be scope creep with behavioral risk.
- Alternatives considered: fold it into `shared/` — rejected, it is handler-local, not cross-cutting.
- Consequences: `handlers/_internal/helpers.ts` survives; the DoD asserts its continued existence.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Large mechanical diff (~25 files) risks a missed import site that typecheck does not catch when a stale path coincidentally resolves | Medium | Zero-residual grep gate (DoD §10) over the exact old path strings + `pnpm -r typecheck` + `eslint-plugin-import` unresolved-specifier check + full test suite | implementer |
| `git mv` + ESM `.js` specifier rewrite: forgetting `.js` extension breaks ESM resolution at runtime while still passing typecheck | Medium | Run the contract + integration suites (real import resolution), not just typecheck; `madge` re-parse confirms graph resolves | implementer |
| Moving `token-bucket` against the report's stated target (D1) risks confusing a reviewer expecting the report's tree | Low | D1 documents the factual correction with grep evidence; reviewer cross-checks `rate-limit.ts:7` imports | reviewer |
| Relocating `webhook-*` now, then the Outbox slice (r6) edits the same files, risks a merge-order coupling | Low | Ship this slice first (audit §9 ordering); r6 plans against the reorganized tree | implementer |
| L3 interface extraction subtly changes `worker.ts` typing if the concrete had wider methods than the port | Low | Port mirrors the concrete's public methods exactly; typecheck + worker tests gate it | implementer |

## Unresolved Questions

- Q1 — Does `webhook-delivery-writer.ts` (persists delivery rows) belong in `persistence/` rather than `webhooks/`? Resolved at plan time: it is webhook-subsystem-specific, not a generic PG helper, so it stays in `webhooks/` (cohesion over layer-purity for a single-subsystem file). `/edge-case-plan` may challenge.
- Q2 — RESOLVED (edge-case EC-1): 5 files under `packages/api/tests/` import moved modules via old paths (3 integration worker tests → graceful-drain/queue; 2 contract documents tests → file-to-text/sha256-hash/url-safety, incl. a dynamic `import()` string at `documents-upload.contract.test.ts:86`). `dogfood/`, `packages/api/scripts`, and root `scripts/` are clean (verified). T3.1 rewire scope + the zero-residual grep now include `packages/api/tests/`.
- Q3 — Is `import/order` lint (alphabetized, newlines-between) going to flag the rewired imports? It is `warn`, not `error` (`eslint.config.ts`), so it will not fail the gate; `--fix` will normalize. Tracked, non-blocking.

## Dependency Graph

```
Phase 0 (snapshot) ──▶ Phase 1 (worker-types extract, break cycle) ──▶ Phase 2 (moves, leaf-first)
                                                                              │
                                                                              ▼
                                                                    Phase 3 (rewire imports)
                                                                              │
                                                                              ▼
                                                            Phase 4 (delete empty dirs + L3 interface)
                                                                              │
                                                                              ▼
                                                            Phase 5 / Final (structural + integration gate)
```

All phases are sequential blockers — each move depends on the cycle being broken and the snapshot existing; rewire depends on all moves; cleanup depends on rewire; the gate depends on cleanup.

---

## Phase 0: Snapshot

**Objective:** Capture the importer map so the rewire pass (Phase 3) is verifiable and complete.

### T0.1 — Snapshot importer maps for every file to move

#### Objective
Produce a checked-in-to-the-implementation-log map of `{moved file → importers}` so Phase 3 can prove zero residual references.

#### Why this step (action + reasoning)
1. **What this step does** — runs `grep -rln '<basename>.js' packages/api/src` for each of the 18 files + the root `scripts`/`dogfood` dirs, recording every import site.
2. **Why it is necessary now** — the rewire (Phase 3) must touch *every* importer or the build breaks; the snapshot is the checklist that makes "did I get them all?" answerable (audit §9 step 1). Doing it first means no move is started blind.

#### Evidence
Importer map already captured in `## Baseline Context § Current callers` (e.g., `auth/middleware.ts` → 10 handlers + `app.ts`).

#### Files to edit
```
(no source edits — produces the importer snapshot in the implementation log)
```

#### Deep file dependency analysis
Read-only enumeration; no file changes. Confirms the `## Baseline Context` caller lists are exhaustive, including non-`src` consumers (Q2).

#### Tasks
1. For each of the 18 files + 2 NEW targets, run the importer grep; record counts.
2. Extend the grep to `packages/api/scripts`, `packages/api/dogfood`, root `scripts/` to answer Q2.
3. Record the snapshot in `knowledge-base/implementations/r5-api-server-structure-reorg/`.

#### TDD
```
RED:     n/a — read-only snapshot task (no production code)
GREEN:   importer snapshot recorded; counts match Baseline Context
REFACTOR: None expected
VERIFY:  grep -rln 'server/lib/\|server/_internal/' packages/api/src --include='*.ts' | wc -l  (records current non-zero baseline)
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] Importer counts recorded for all 20 paths — verified by `grep -rln '<basename>.js' packages/api` per path producing the snapshot.
- [ ] Q2 answered: any non-`src` references to old paths are listed (or "none").

#### DoD (Definition of Done)
- [ ] Snapshot persisted in the implementation log.

---

## Phase 1: Break the type cycle

**Objective:** Extract `PipelineCtx` + `ExecuteStageFn` to `worker-types.ts` so `madge` reports 0 cycles (L2).

### T1.1 — Extract worker types to `worker-types.ts`

#### Objective
Move the two type declarations out of `worker.ts` into a new `worker-types.ts`, and update both `worker.ts` and `worker-stage-executor.ts` to import them from there.

#### Why this step (action + reasoning)
1. **What this step does** — creates `packages/api/src/worker-types.ts` exporting `PipelineCtx` (currently `worker.ts:109`) and `ExecuteStageFn` (`worker.ts:128`); rewrites `worker-stage-executor.ts:38` to `import type` from `./worker-types.js`; rewrites `worker.ts` to import them from `./worker-types.js`.
2. **Why it is necessary now** — it is the smallest-blast-radius change (3 files) and must precede the moves so the post-move `madge` gate (Phase 5) starts from a cycle-free graph (audit §9 step 2, finding L2).

#### Evidence
`worker-stage-executor.ts:38` `import type { ExecuteStageFn, PipelineCtx } from './worker.js'`; `worker.ts:504` dynamic `await import('./worker-stage-executor.js')`. `madge --circular --extensions ts packages/api/src` currently reports exactly this one cycle (verified Phase 1 of audit).

#### Files to edit
```
packages/api/src/worker-types.ts — NEW: export interface PipelineCtx + export type ExecuteStageFn
packages/api/src/worker.ts — remove the two type decls; import them from ./worker-types.js
packages/api/src/worker-stage-executor.ts — change l.38 import source to ./worker-types.js
```

#### Deep file dependency analysis
- `worker.ts` (Baseline row, 539 LoC): the two type decls move out; the value/runtime code (boot, dynamic import at l.504) stays. Downstream: `worker.test.ts`, `worker-boot.test.ts` import worker — unaffected (types re-exported transitively is NOT done; tests import values, not these types directly).
- `worker-stage-executor.ts` (Baseline row, 222 LoC): only its type-import source line changes. Downstream: `worker-stage-executor.test.ts` — unaffected.

#### Deep Dives
- Invariant: `PipelineCtx` and `ExecuteStageFn` keep identical shapes (cite Baseline `Invariants to preserve`). Pure move — no field/signature change.
- Edge case: if other files import these types from `worker.ts` indirectly, they must be rewired too — Phase 0 snapshot confirms only `worker-stage-executor.ts` does.

#### Tasks
1. Create `worker-types.ts` with the two declarations (copied verbatim).
2. Delete the declarations from `worker.ts`; add `import type { PipelineCtx, ExecuteStageFn } from './worker-types.js'`.
3. Repoint `worker-stage-executor.ts:38` to `./worker-types.js`.

#### TDD
```
RED:     npx madge --circular --extensions ts packages/api/src  → currently reports 1 cycle (the RED state to eliminate)
GREEN:   after extraction, npx madge --circular --extensions ts packages/api/src → 0 cycles
REFACTOR: None expected (verbatim type move)
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `npx madge --circular --extensions ts packages/api/src` returns 0 cycles.
- [ ] `pnpm --filter @usetheo/rag-api typecheck` clean.
- [ ] Worker + stage-executor tests green — `pnpm --filter @usetheo/rag-api test worker` exits 0.
- [ ] Pass: size — `worker-types.ts` ≤ 500 lines (will be ~30).

#### DoD (Definition of Done)
- [ ] All tasks completed; tests green; zero type errors; lint clean.

---

## Phase 2: Relocate files by concern (leaf-first)

**Objective:** `git mv` the 18 files into named concern folders, each with its co-located test.

### T2.1 — Promote webhook subsystem → `server/webhooks/` (+ url-safety)

#### Objective
Move `webhook-enqueuer`, `webhook-delivery-worker`, `webhook-delivery-writer`, `webhook-sender`, `webhook-signing` (from `_internal/`) and `url-safety.ts` (from `lib/`) into `server/webhooks/`, with their `*.test.ts` siblings.

#### Why this step (action + reasoning)
1. **What this step does** — `git mv` the 5 webhook files + url-safety (its only consumers are webhook-delivery-worker + documents + app) into a new `server/webhooks/` folder.
2. **Why it is necessary now** — resolves M2's core symptom (a buried ~520-LOC subsystem) and co-locates the SSRF guard with its primary consumer (audit §8 responsibility table). Webhooks form the largest cohesive cluster, so promoting them first makes the remaining `_internal/` residue obvious.

#### Evidence
Audit M2 (`_internal/` dumping ground); importer map (Baseline): `webhook-enqueuer`←collections.ts; `webhook-delivery-worker`←server.ts; `webhook-sender`/`webhook-signing`←server.ts + delivery-worker; `url-safety`←app.ts, documents.ts, delivery-worker.

#### Files to edit
```
packages/api/src/server/_internal/webhook-enqueuer.ts (+.test.ts) → server/webhooks/
packages/api/src/server/_internal/webhook-delivery-worker.ts (+.test.ts) → server/webhooks/
packages/api/src/server/_internal/webhook-delivery-writer.ts (+.test.ts) → server/webhooks/
packages/api/src/server/_internal/webhook-sender.ts (+.test.ts) → server/webhooks/
packages/api/src/server/_internal/webhook-signing.ts (+.test.ts) → server/webhooks/
packages/api/src/server/lib/url-safety.ts (+.test.ts) → server/webhooks/
```

#### Deep file dependency analysis
Each file's exports are unchanged; only their location moves. Intra-subsystem imports (delivery-worker→sender/signing/url-safety, enqueuer→delivery-writer) become same-folder relative imports (rewired in Phase 3). Downstream importers (server.ts, app.ts, collections.ts, documents.ts) rewired in Phase 3.

#### Deep Dives
- Invariant: HMAC signing, SSRF guard, delivery semantics byte-for-byte unchanged (Baseline invariants). Pure move.
- Edge case: `webhook-delivery-writer.ts` stays in `webhooks/` per Q1 resolution (subsystem-specific).

#### Tasks
1. `mkdir -p packages/api/src/server/webhooks`.
2. `git mv` each of the 6 files (+ test siblings) into `webhooks/`.

#### TDD
```
RED:     ls packages/api/src/server/webhooks/webhook-enqueuer.ts  → absent before move
GREEN:   after git mv, the 6 files (+tests) exist under webhooks/; old paths gone
REFACTOR: None (imports rewired in Phase 3, gated there)
VERIFY:  git status --porcelain && ls packages/api/src/server/webhooks/
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] 6 source files + their tests present under `server/webhooks/`.
- [ ] Old `_internal/webhook-*` and `lib/url-safety.ts` paths no longer exist.

#### DoD (Definition of Done)
- [ ] `git mv` recorded (history preserved); typecheck deferred to Phase 3 (imports not yet rewired — expected RED until then).

### T2.2 — Move selection wiring → `server/providers/`

#### Objective
Move `embedder-selection.ts` + `llm-provider-selection.ts` (from `_internal/`) into `server/providers/`.

#### Why this step (action + reasoning)
1. **What this step does** — `git mv` the two selection modules (+ `llm-provider-selection.test.ts`) into `server/providers/`.
2. **Why it is necessary now** — separates composition wiring from the (now-removed) webhook subsystem (audit §8); both are consumed at `app.ts`/`worker-stage-executor.ts`.

#### Evidence
Importer map: `embedder-selection`←app.ts, worker-stage-executor.ts; `llm-provider-selection`←app.ts.

#### Files to edit
```
packages/api/src/server/_internal/embedder-selection.ts → server/providers/
packages/api/src/server/_internal/llm-provider-selection.ts (+.test.ts) → server/providers/
```

#### Deep file dependency analysis
Exports unchanged; importers `app.ts` + `worker-stage-executor.ts` rewired in Phase 3.

#### Tasks
1. `mkdir -p packages/api/src/server/providers`; `git mv` both (+ test).

#### TDD
```
RED:     ls packages/api/src/server/providers/embedder-selection.ts → absent
GREEN:   files present under providers/; old paths gone
REFACTOR: None
VERIFY:  git status --porcelain && ls packages/api/src/server/providers/
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] Both files (+ test) under `server/providers/`; old paths gone.

#### DoD (Definition of Done)
- [ ] `git mv` recorded.

### T2.3 — Move `queue/`, `ingest/`, `persistence/` concern folders

#### Objective
`git mv` `queue.ts`+`graceful-drain.ts`→`server/queue/`; `file-to-text.ts`+`ingest-state-machine.ts`→`server/ingest/`; `pg-errors.ts`→`server/persistence/`.

#### Why this step (action + reasoning)
1. **What this step does** — three small concern folders carved out of `lib/` (audit §8 responsibility table).
2. **Why it is necessary now** — these are the queue-lifecycle, ingest-conversion, and PG-error concerns; grouping them by concern is the M1 fix.

#### Evidence
Audit M1; importer map: `queue`←5 prod sites; `graceful-drain`←server.ts/worker.ts/worker-stage-executor.ts; `ingest-state-machine`←6 sites; `file-to-text`←documents*; `pg-errors`←documents.ts.

#### Files to edit
```
packages/api/src/server/lib/queue.ts (+.test.ts) → server/queue/
packages/api/src/server/lib/graceful-drain.ts (+.test.ts) → server/queue/
packages/api/src/server/lib/file-to-text.ts (+.test.ts) → server/ingest/
packages/api/src/server/lib/ingest-state-machine.ts (+.test.ts) → server/ingest/
packages/api/src/server/lib/pg-errors.ts (+.test.ts) → server/persistence/
```

#### Deep file dependency analysis
Exports unchanged; importers rewired in Phase 3. `pg-errors.ts` (api copy) stays a separate file from the core twin (I1 deferred — do NOT merge).

#### Tasks
1. `mkdir -p` the three folders; `git mv` each file (+ test siblings).

#### TDD
```
RED:     ls packages/api/src/server/queue/queue.ts → absent
GREEN:   files present under queue//ingest//persistence/; old lib/ paths gone
REFACTOR: None
VERIFY:  git status --porcelain && ls packages/api/src/server/queue/ packages/api/src/server/ingest/ packages/api/src/server/persistence/
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] 5 files (+ tests) relocated to the three concern folders — `ls packages/api/src/server/queue packages/api/src/server/ingest packages/api/src/server/persistence` lists all 5.

#### DoD (Definition of Done)
- [ ] `git mv` recorded.

### T2.4 — Move `shared/` primitives (incl. token-bucket per D1)

#### Objective
`git mv` `sha256-hash.ts`+`parse-limit.ts`+`token-bucket.ts` (from `lib/`) and `handler-errors.ts` (from `_internal/`) into `server/shared/`.

#### Why this step (action + reasoning)
1. **What this step does** — relocate the genuinely cross-cutting tiny primitives + handler error mapping into an explicitly-named `shared/` (not a catch-all — each file is a named primitive).
2. **Why it is necessary now** — completes M1/M2 emptying; `token-bucket` goes here (D1) not `middleware/` because rate-limit does not use it.

#### Evidence
D1 (grep: `rate-limit.ts:7` imports only hono); importer map: `handler-errors`←5 handlers + helpers; `sha256-hash`←documents.ts; `parse-limit`←webhooks/chunks; `token-bucket`←worker.ts/worker-stage-executor.ts.

#### Files to edit
```
packages/api/src/server/lib/sha256-hash.ts (+.test.ts) → server/shared/
packages/api/src/server/lib/parse-limit.ts → server/shared/
packages/api/src/server/lib/token-bucket.ts (+.test.ts) → server/shared/
packages/api/src/server/_internal/handler-errors.ts → server/shared/
```

#### Deep file dependency analysis
Exports unchanged; importers (handlers, worker, documents) rewired in Phase 3.

#### Tasks
1. `mkdir -p packages/api/src/server/shared`; `git mv` the 4 files (+ tests).

#### TDD
```
RED:     ls packages/api/src/server/shared/token-bucket.ts → absent
GREEN:   4 files (+tests) under shared/; old paths gone
REFACTOR: None
VERIFY:  git status --porcelain && ls packages/api/src/server/shared/
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] 4 files (+ tests) under `server/shared/`; `token-bucket` is in `shared/` (D1), not `middleware/`.

#### DoD (Definition of Done)
- [ ] `git mv` recorded.

### T2.5 — Consolidate middleware → `server/middleware/auth.ts`

#### Objective
`git mv` `auth/middleware.ts` → `server/middleware/auth.ts` (joining `rate-limit.ts`), keeping verifiers in `auth/`.

#### Why this step (action + reasoning)
1. **What this step does** — relocate the bearer-auth Hono middleware so all Hono middleware live under `middleware/`; auth *verifiers* (`api-key-verifier`, etc.) stay in `auth/`.
2. **Why it is necessary now** — resolves L1 (middleware split across two non-adjacent dirs); a reader scanning `middleware/` now discovers both middlewares.

#### Evidence
L1; importer map: `auth/middleware.ts` ← 10 handlers + app.ts.

#### Files to edit
```
packages/api/src/server/auth/middleware.ts (+.test.ts) → server/middleware/auth.ts (+ auth.test.ts)
```

#### Deep file dependency analysis
Exports (`bearerAuth`, `getPrincipal`) unchanged; 11 importers rewired in Phase 3. Verifiers untouched.

#### Tasks
1. `git mv packages/api/src/server/auth/middleware.ts packages/api/src/server/middleware/auth.ts` (+ test).

#### TDD
```
RED:     ls packages/api/src/server/middleware/auth.ts → absent
GREEN:   middleware/auth.ts present; auth/middleware.ts gone; middleware/ has rate-limit.ts + auth.ts
REFACTOR: None
VERIFY:  git status --porcelain && ls packages/api/src/server/middleware/
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `middleware/auth.ts` + `middleware/rate-limit.ts` co-located; `auth/middleware.ts` gone; verifiers remain in `auth/`.

#### DoD (Definition of Done)
- [ ] `git mv` recorded.

---

## Phase 3: Rewire imports (single atomic pass)

**Objective:** Rewrite every importer specifier to the new paths; typecheck + lint + tests confirm behavior preservation.

### T3.1 — Rewire all relative `.js` import specifiers

#### Objective
Update all ~50 import sites across importers (handlers, app.ts, server.ts, worker*.ts, stores, helpers, intra-subsystem) to the relocated paths, preserving `import type` vs value and the `.js` ESM extension.

#### Why this step (action + reasoning)
1. **What this step does** — one pass over every importer identified in Phase 0, repointing specifiers from `server/lib/*` / `server/_internal/*` / `auth/middleware.js` to the new concern folders.
2. **Why it is necessary now** — Phase 2 left the graph broken (RED); this is the GREEN that restores it. Doing it as one atomic pass (audit §9 step 11) keeps the diff coherent and the zero-residual gate meaningful.

#### Evidence
Phase 0 importer snapshot; `eslint.config.ts` `consistent-type-imports: error` (must keep `import type`); `vitest.contract.config.ts:8` (tests still discovered).

#### Files to edit
```
packages/api/src/server/app.ts — url-safety, embedder/llm-selection, auth middleware paths
packages/api/src/server.ts — webhook-delivery-worker, webhook-sender/signing, queue, graceful-drain paths
packages/api/src/worker.ts — queue, graceful-drain, ingest-state-machine, token-bucket paths
packages/api/src/worker-stage-executor.ts — graceful-drain, token-bucket, embedder-selection paths
packages/api/src/server/handlers/*.ts — handler-errors, parse-limit, file-to-text, sha256-hash, queue, ingest-state-machine, url-safety, pg-errors, auth-middleware paths
packages/api/src/server/handlers/_internal/helpers.ts — queue, ingest-state-machine paths (file itself stays — D4)
packages/api/src/server/store/checkpoints-store-pg.ts, documents-store*.ts — ingest-state-machine path
packages/api/src/server/webhooks/*.ts — intra-subsystem relative imports (enqueuer→delivery-writer, delivery-worker→sender/signing/url-safety)
packages/api/tests/integration/worker-pipeline.integration.test.ts — graceful-drain path (EC-1)
packages/api/tests/integration/worker-drain.integration.test.ts — graceful-drain, queue paths (EC-1)
packages/api/tests/integration/worker-pipeline-abort.integration.test.ts — graceful-drain path (EC-1)
packages/api/tests/contract/documents-upload.contract.test.ts — file-to-text (dynamic import string l.86), url-safety paths (EC-1, EC-3)
packages/api/tests/contract/documents.contract.test.ts — sha256-hash, url-safety paths (EC-1)
```

#### Deep file dependency analysis
Every importer from `## Baseline Context § Current callers` is touched exactly where it references a moved module. `import type` lines stay `import type` (lint error otherwise). The `.js` extension is mandatory (ESM `NodeNext`).

#### Deep Dives
- Invariant: no runtime edge changes — only module specifiers. After rewire, `madge` must re-parse the full graph with 0 cycles and 0 unresolved.
- Edge case: a forgotten `.js` extension typechecks but fails at runtime → the integration suite (real resolution) is the catch.

#### Tasks
1. For each importer, rewrite the specifier to the new relative path (keep `.js`, keep `import type`).
2. Run `eslint --fix` to normalize `import/order`.
3. Iterate until typecheck + lint clean.

#### TDD
```
RED:     pnpm --filter @usetheo/rag-api typecheck  → fails (broken specifiers after Phase 2 moves)
GREEN:   after rewire, typecheck clean; pnpm --filter @usetheo/rag-api test green
REFACTOR: eslint --fix normalizes import/order
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api lint && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `pnpm --filter @usetheo/rag-api typecheck` clean.
- [ ] `pnpm --filter @usetheo/rag-api lint` zero errors.
- [ ] `pnpm --filter @usetheo/rag-api test` green (contract suite, in-memory fakes).
- [ ] `npx madge --circular --extensions ts packages/api/src` = 0 cycles, 0 unresolved.

#### DoD (Definition of Done)
- [ ] All importers rewired; tests + typecheck + lint green.

---

## Phase 4: Cleanup + L3 interface

**Objective:** Delete the emptied dirs and add the checkpoints Repository port.

### T4.1 — Remove emptied `lib/` + server-root `_internal/`

#### Objective
Confirm `server/lib/` and `server/_internal/` are empty (only moved files were there) and remove them.

#### Why this step (action + reasoning)
1. **What this step does** — `rmdir`/`git` removes the now-empty `server/lib/` and `server/_internal/` directories.
2. **Why it is necessary now** — leaving empty dirs (or stragglers) re-invites the smell; audit §9 step 12 + the validation checklist (`test ! -d server/lib`).

#### Evidence
Audit §10 checklist: `test ! -d packages/api/src/server/lib`. `handlers/_internal/` is a DIFFERENT dir (D4) and must remain.

#### Files to edit
```
packages/api/src/server/lib/ — removed (empty)
packages/api/src/server/_internal/ — removed (empty)
```

#### Deep file dependency analysis
After Phase 2 every file moved out; nothing should remain. If anything remains, it was not in scope — stop and surface.

#### Tasks
1. Verify both dirs empty; remove them.
2. Confirm `handlers/_internal/helpers.ts` still exists (D4).

#### TDD
```
RED:     test -d packages/api/src/server/lib  → true (before removal)
GREEN:   test ! -d packages/api/src/server/lib && test ! -d packages/api/src/server/_internal && test -f packages/api/src/server/handlers/_internal/helpers.ts
REFACTOR: None
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `server/lib/` and server-root `_internal/` gone.
- [ ] `handlers/_internal/helpers.ts` still present (D4).

#### DoD (Definition of Done)
- [ ] Dirs removed; suite green.

### T4.2 — Add `CheckpointsRepository` port (L3)

#### Objective
Create `server/store/checkpoints-store.ts` with the `CheckpointsRepository` interface; have `checkpoints-store-pg.ts` `implements` it; `worker.ts` depends on the port via `import type`.

#### Why this step (action + reasoning)
1. **What this step does** — extracts the public method surface of `checkpoints-store-pg.ts` into an interface and wires the worker to the interface, restoring the port/adapter symmetry every other store has.
2. **Why it is necessary now** — the goal mandates all report points; L3 is pure-additive and closes the last open finding (audit L3; `architecture.md §2` DIP).

#### Evidence
Baseline: `checkpoints-store-pg.ts` (128 LoC) is the only store without a `*-store.ts` twin; sole consumer `worker.ts`.

#### Files to edit
```
packages/api/src/server/store/checkpoints-store.ts — NEW: export interface CheckpointsRepository
packages/api/src/server/store/checkpoints-store-pg.ts — add `implements CheckpointsRepository`
packages/api/src/worker.ts — import type the interface for the field type
```

#### Deep file dependency analysis
Interface mirrors the concrete's public methods exactly (no widening). `worker.ts` field type changes from concrete to interface — runtime wiring unchanged (still injected the PG impl at composition).

#### Deep Dives
- Invariant: the PG adapter's public methods are unchanged; the interface is a structural supertype. Typecheck proves `implements` holds.
- Edge case: if the concrete exposes methods the worker doesn't use, the interface includes only what the worker depends on (ISP, `architecture.md`); document any omission.

#### Pseudo-code / Signatures
```pseudocode
// checkpoints-store.ts (NEW)
export interface CheckpointsRepository {
  // mirror exactly the public methods worker.ts calls on the concrete
  <method>(...): Promise<...>
}
// checkpoints-store-pg.ts
export class PgCheckpointsStore implements CheckpointsRepository { ... }  // body unchanged
```

#### Tasks
1. Read `checkpoints-store-pg.ts` public methods consumed by `worker.ts`.
2. Declare `CheckpointsRepository` with those methods.
3. Add `implements CheckpointsRepository`; repoint `worker.ts` field type to the interface.

#### TDD
```
RED:     pnpm --filter @usetheo/rag-api typecheck after adding `implements` with a mismatched interface → fails (proves the interface is checked)
GREEN:   interface matches; typecheck clean; worker tests green
REFACTOR: None
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `checkpoints-store.ts` exists; `checkpoints-store-pg.ts implements CheckpointsRepository`.
- [ ] `worker.ts` depends on the interface (`import type`), not the concrete, for its field type.
- [ ] Typecheck + worker tests green — `pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test worker` exits 0.

#### DoD (Definition of Done)
- [ ] Port added; suite green; zero type errors.

---

## Phase 5: Structural gate

**Objective:** Hard-gate the behavior-preserving migration before handoff.

### T5.1 — Structural-migration gate

#### Objective
Run typecheck + lint + contract + integration suites + the zero-residual grep + madge as the migration's structural exit gate (audit §9 step 13).

#### Why this step (action + reasoning)
1. **What this step does** — executes the full behavior-preservation gate over the reorganized tree.
2. **Why it is necessary now** — this is the proof the moves changed nothing observable (audit §10 checklist); it must pass before `/code-quality` + `/review`.

#### Evidence
Audit §10 validation checklist (all 9 items).

#### Files to edit
```
(no source edits — verification only; CHANGELOG.md [Unreleased] updated here)
```

#### Tasks
1. Run the full gate (see VERIFY).
2. Update `CHANGELOG.md [Unreleased] § Changed` with the reorg entry (Unbreakable Rule 6).

#### TDD
```
RED:     n/a (gate task)
GREEN:   every gate command exits 0; zero-residual grep empty; madge 0 cycles
REFACTOR: None
VERIFY:  pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint && pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-api test:integration
```

#### Concurrency tests
**(none — single-threaded)** — pure file relocation / type extraction / verification; no concurrency logic is added or modified, and any relocated file's existing concurrency tests run unchanged.

#### Acceptance Criteria
- [ ] `pnpm -r typecheck` clean.
- [ ] `pnpm --filter @usetheo/rag-api lint` zero errors.
- [ ] `pnpm --filter @usetheo/rag-api test` green.
- [ ] `pnpm --filter @usetheo/rag-api test:integration` green (or SKIP when no `THEORAG_PG_URI`).
- [ ] Zero-residual grep (DoD §10) returns 0 matches — `grep -rc '...' packages/api ... | awk -F: '{s+=$2} END{exit s}'`.
- [ ] `npx madge --circular --extensions ts packages/api/src` = 0.

#### DoD (Definition of Done)
- [ ] All gate commands green; CHANGELOG updated.

---

## Coverage Matrix

| # | Gap / Requirement (report finding) | Task(s) | Resolution |
|---|---|---|---|
| 1 | M1 — `api/server/lib/` generic catch-all (cohesion 2/5) | T2.3, T2.4, T4.1 | 9 files distributed into queue/ingest/persistence/shared; `lib/` removed |
| 2 | M2 — `api/server/_internal/` server-root dumping ground | T2.1, T2.2, T2.4, T4.1 | webhooks→webhooks/, selection→providers/, handler-errors→shared/; `_internal/` removed |
| 3 | L1 — middleware split across two dirs | T2.5 | `auth/middleware.ts` → `middleware/auth.ts`; verifiers stay in `auth/` |
| 4 | L2 — worker↔stage-executor type cycle | T1.1 | `worker-types.ts` owns the two types; madge 0 cycles |
| 5 | L3 — checkpoints lacks Repository port | T4.2 | `CheckpointsRepository` interface added; pg store implements it |
| 6 | §9 step 1 — snapshot importer maps | T0.1 | importer snapshot recorded + Q2 answered |
| 7 | §9 step 11 — atomic rewire pass | T3.1 | all ~50 import sites rewired; typecheck/lint/test green |
| 8 | §9 step 12 — remove emptied dirs | T4.1 | `lib/` + `_internal/` removed; `handlers/_internal/` preserved (D4) |
| 9 | §9 step 13 — structural gate | T5.1 + Final | full suite + zero-residual grep + madge gate |
| 10 | D1 — token-bucket correct home | T2.4 | token-bucket → `shared/` (rate-limit does not use it) |

**Coverage: 10/10 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag-api test` + `test:integration` green.
- [ ] Zero type errors — `pnpm -r typecheck`.
- [ ] Zero lint errors — `pnpm --filter @usetheo/rag-api lint`.
- [ ] File-size budget respected (per `rules/architecture.md`) — no moved/new file exceeds 500 lines (largest is `webhook-delivery-worker.ts` at 207).
- [ ] CHANGELOG.md updated under `[Unreleased] § Changed`.
- [ ] Backward compatibility preserved — no public HTTP/contract/schema change; `@usetheo/rag-api` is private (no cross-repo consumers).
- [ ] Plan-specific criteria:
  - [ ] **Zero-residual grep** — `! grep -rn "server/lib/\|server/_internal/webhook\|server/_internal/embedder\|server/_internal/llm-provider\|server/_internal/handler-errors\|auth/middleware.js" packages/api/src packages/api/tests packages/api/scripts packages/api/dogfood --include=*.ts` returns nothing.
  - [ ] `test ! -d packages/api/src/server/lib` and `test ! -d packages/api/src/server/_internal`.
  - [ ] `test -f packages/api/src/server/handlers/_internal/helpers.ts` (D4 untouched).
  - [ ] `npx madge --circular --extensions ts packages/api/src` = 0 cycles (confirms L2 gone).
  - [ ] `token-bucket.ts` resides in `server/shared/` (D1), not `middleware/`.
- [ ] **Runtime-metric proof** — n/a (no new counters; behavior-preserving).
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND merge, move plan to `knowledge-base/plans/completed/`.

## Failure scenarios (when I/O external)

```
(none — no external I/O touched)
```

Rationale: every moved file's external-I/O behavior (pg, pg-boss, outbound webhook HTTP) is byte-for-byte unchanged — this plan only relocates files and rewrites import specifiers. The resilience behavior of the moved files is unchanged and remains covered by their existing co-located + integration tests, which run as the Phase 5 / Final gate. No new failure mode is introduced.

## Final Phase: Integration Validation (MANDATORY)

> Runs after Phases 0–5. The plan is not done until the chain passes.

**Objective:** Validate the reorganized tree behaves identically in a real workload.

### Execution

```
pnpm -r typecheck
pnpm --filter @usetheo/rag-api lint
pnpm --filter @usetheo/rag-api test
pnpm --filter @usetheo/rag-api test:integration
npx madge --circular --extensions ts packages/api/src
# zero-residual grep (must return nothing):
! grep -rn "server/lib/\|server/_internal/webhook\|server/_internal/embedder\|server/_internal/llm-provider\|server/_internal/handler-errors\|auth/middleware.js" packages/api/src packages/api/tests packages/api/scripts packages/api/dogfood --include=*.ts
```

Dogfood E2E (requires `OPENAI_API_KEY` + Postgres) — WARN-but-continue per `rules/cycle-dogfood-run.md`:

```
pnpm --filter @usetheo/rag-api dogfood-run
```

### Acceptance Criteria

- [ ] All test suites green — `pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-api test:integration` exit 0 (dogfood WARN-but-continue).
- [ ] Zero type errors and zero lint errors — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint` exit 0.
- [ ] `madge --circular --extensions ts packages/api/src` = 0 cycles.
- [ ] Zero-residual grep empty — the `grep -rn` command in §Execution returns 0 lines.
- [ ] Runtime-metric proof — n/a; this slice adds 0 new counters (`grep -c 'new Counter\|metric' diff` = 0).
- [ ] Failure scenarios — `## Failure scenarios` literally declares `(none — no external I/O touched)`.

### If Validation Fails

1. Identify plan-caused vs pre-existing failures (compare against pre-reorg `git stash` baseline if needed).
2. Fix all plan-caused failures (almost always a missed/wrong import specifier).
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blockers.
