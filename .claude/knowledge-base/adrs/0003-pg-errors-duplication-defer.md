# ADR 0003 — Defer extracting the duplicated `pg-errors` helper (I1)

- **Status:** Accepted
- **Date:** 2026-06-20
- **Deciders:** project owner
- **Context source:** architecture audit `architect-output/codebase-architect-report.md` finding **I1** (INFO, "recorded, deliberately deferred"), reaffirmed during the `r5-api-server-structure-reorg` slice.

## Context

The 2026-06-19 architecture audit flagged **I1**: PG-error introspection knowledge is duplicated across two files that share the `PgError` shape and the `MAX_CAUSE_CHAIN_DEPTH = 10` cause-walk algorithm:

- `packages/core/src/domain/pipeline/_internal/pg-errors.ts` (core copy; consumed by the ingest pipeline)
- `packages/api/src/server/persistence/pg-errors.ts` (api copy; consumed by `handlers/documents.ts`) — relocated from `lib/` to `persistence/` during `r5` but otherwise unchanged.

Both files were confirmed present and structurally twinned (each declares `PgError` + `MAX_CAUSE_CHAIN_DEPTH`). The duplication is **DIP-forced**: `@usetheo/rag` (core) cannot import from `@usetheo/rag-api` (api) — the dependency direction is api → core only (`rules/architecture.md §1`). So the api cannot simply re-use the core copy, and the core cannot depend on the api copy.

The `/goal` directive asked to resolve **all** points of the architecture report. I1 is the one point whose report-recommended resolution is explicitly **"do not act now"**: *"Rule-of-3 is not triggered (only 2 copies). Action: do not extract now (YAGNI); record as a future `@usetheo/pg-shared` candidate if a 3rd consumer appears."*

## Decision

**Defer the extraction.** Do NOT create a shared `@usetheo/pg-shared` package (or move the helper into an existing shared surface) at this time. The two copies remain, each owned by its layer.

The point is **resolved as a documented decision**, not as code change — this ADR is the resolution.

## Rationale

- **DRY applies to knowledge, not lines (CLAUDE.md §12).** This is genuine knowledge duplication (the cause-walk algorithm), so it is a real, tracked debt — but DRY says extract on the **third** concrete occurrence (Rule of 3), and there are only **two**.
- **YAGNI (CLAUDE.md §11).** A new workspace package (`@usetheo/pg-shared`) is a non-trivial unit: its own `package.json`, build, version, exports map, and a new node in the dependency graph — to host ~30 lines shared by exactly two consumers. The maintenance cost of the package exceeds the cost of the duplication today.
- **Don't reinvent / don't over-abstract (CLAUDE.md §9, §13.5 DIP anti-patterns).** Creating an abstraction package for a single tiny helper with two consumers is premature abstraction.
- **The duplication is contained and low-risk.** Both copies are pure functions over the `pg` error shape with no side effects; they drift only if the `pg` error contract changes, which is rare and would surface in both layers' tests.

## Alternatives considered

1. **Extract now into a new `@usetheo/pg-shared` workspace package** — REJECTED: premature (Rule-of-3 not met); adds a package + build + dependency node for ~30 lines / 2 consumers (YAGNI).
2. **Move the helper into `@usetheo/rag` (core) and have api import it** — REJECTED *for the api copy's full needs*: viable for the shared cause-walk, but the api copy also maps errors to HTTP-shaped concerns the core (domain) layer should not own; folding api-specific mapping into core would invert the dependency intent and leak interface concerns into the domain.
3. **Move into `@usetheo/rag-api`'s new `persistence/` and have core import it** — REJECTED: violates `architecture.md §1` (core cannot import api).
4. **Accept + document the defer (this ADR)** — ACCEPTED.

## Consequences

- **Enables:** the team ships the r5/r6 slices without a speculative package; the duplication is now an explicitly tracked, owner-approved decision rather than an accidental smell.
- **Constrains:** if the `pg` error contract changes, BOTH copies must be updated in lockstep (the `MAX_CAUSE_CHAIN_DEPTH = 10` constant in particular). Each file header already documents the twin relationship.
- **Trigger to revisit (Rule of 3):** when a **third** consumer of the `PgError`/cause-walk knowledge appears, extract `@usetheo/pg-shared` (or the most-appropriate shared surface) and migrate all three consumers. At that point this ADR is superseded.

## Cross-references

- Architecture audit finding I1: `architect-output/codebase-architect-report.md` (§4 INFO, §6 coupling note).
- DIP boundary: `rules/architecture.md §1`, `§2`.
- Unbreakable principles: CLAUDE.md §9 (don't reinvent), §11 (YAGNI), §12 (DRY = knowledge), §13.5 (DIP anti-patterns).
- The two twinned files: `packages/core/src/domain/pipeline/_internal/pg-errors.ts`, `packages/api/src/server/persistence/pg-errors.ts`.
