# ADR 0003 — `@usetheo/rag/vectorstore` subpath export trades lib statelessness for slice-mínimo velocity (DEFERRED REMEDIATION)

**Status:** Accepted (with deferred remediation)
**Date:** 2026-06-05
**Slice:** `r4-api-collections-pg` (R4.1.2)
**Review finding:** F-arch-1 (HIGH) — review report `.claude/knowledge-base/reviews/r4-api-collections-pg-review-2026-06-05.md`
**Related plan ADRs:** D1 (where Postgres repo lives), D10 (Drizzle deps added to packages/api)

## Context

R4.1.2 needed a Drizzle ORM schema reference (`collections` table definition) inside `packages/api/src/server/store/collections-store-pg.ts`. The schema is canonically defined in `packages/rag/src/vectorstore/schema.ts`. Three options were available:

| Option | Description | Cost |
|---|---|---|
| (a) **Shared workspace package** | Extract schema to `@usetheo/rag-schema` consumed by both `@usetheo/rag` and `@usetheo/rag-api` | High — new workspace package + refactor of all packages/rag imports + ROADMAP updates + version coordination |
| (b) **Inline duplicate Drizzle table** | Define a minimal 4-column Drizzle table inside `packages/api/src/server/store/` mirroring just what the slice-mínimo uses | Medium — schema duplication; ongoing drift risk between lib's richer schema and api's minimal copy; violates DRY for the SOT of the table layout |
| (c) **Public subpath export from lib** | Add `"./vectorstore"` to `packages/rag/package.json:exports` and import the canonical `collections` table from `@usetheo/rag/vectorstore` | Low — 5 LoC change; the slice ships in hours |

We chose **option (c)**. This decision was implicit in plan ADR D10 + EC-4 absorbed; the review's architecture agent flagged it explicitly as a leaky-abstraction concern after the fact.

## Decision

The lib (`@usetheo/rag`) exposes its Drizzle schema via the `./vectorstore` subpath export. Consumers (currently only `@usetheo/rag-api`) import raw Drizzle table objects (`pgTable(...)` returns) from `@usetheo/rag/vectorstore`. This creates a tighter-than-ideal coupling between consumer and lib:

1. **Drizzle major version lockstep** — both packages must use the same `drizzle-orm` major; D10 already enforces this via shared version pin.
2. **Schema column layout coupling** — when the lib's `collections` table evolves (R4.1.x adds a real `metadata` column? a future slice adds new columns?), the consumer must re-typecheck against the new shape.
3. **Lib statelessness identity contradiction** — D1's Rationale says "`@usetheo/rag` lib is stateless by design"; exporting Drizzle tables from the lib is at minimum a documentation drift, at most a values-level contradiction.

The slice-mínimo `metadata` field aliasing to `metadata_schema` column (see plan ADR D5 + EC-1 reconciliation) is also a manifestation of this coupling: the consumer needs to know the lib's column names.

## Rationale

Shipping the DIP swap was the goal of R4.1.2. The slice was already 14 tasks across 5 phases; introducing a new workspace package (option a) would have inflated scope significantly and delayed the slice by days. Option (b) trades clean isolation for ongoing maintenance burden (drift risk between two definitions of the same table) — over R4.1.3+ slices this would have compounded.

Option (c) is honest about the coupling and admits the cost in this ADR. The remediation path is deferred until either:

- A second consumer package needs the schema (Rule of 3: today we have one consumer; not enough to extract).
- The lib's identity claim "stateless by design" needs to be re-asserted hard (e.g., publishing the lib as a standalone OSS package where consumers should NOT need Drizzle awareness).

## Alternatives considered

- **(a) Shared workspace package `@usetheo/rag-schema`** — chosen as the eventual remediation target. The `@usetheo/memory` ecosystem already uses this pattern; we should mirror when the second consumer appears.
- **(b) Inline duplicate Drizzle table inside packages/api** — rejected because it would diverge from packages/rag's canonical schema and require coordinated updates on every schema change.
- **(c+) Expose a stable narrowed type** (e.g., `CollectionSchemaRef`) instead of the raw `pgTable` — viable but adds wrapper complexity to the lib for what is currently one consumer; revisit when the second consumer arrives.

## Consequences

**Accepted today:**
- `packages/rag/package.json:exports` ships `./vectorstore` pointing at `./src/vectorstore/index.ts` (commit 52c4107).
- `packages/api/src/server/store/collections-store-pg.ts:47` imports `collections` from `@usetheo/rag/vectorstore` (commit ba70df8).
- Future Drizzle major bumps in `@usetheo/rag` require synchronized bumps in `@usetheo/rag-api`'s `drizzle-orm` dep (D10 already pins matched versions).
- Documentation drift: the lib's `D1` rationale "lib is stateless by design" should be updated to acknowledge "lib publishes its Drizzle schema as a public surface for tightly-coupled consumers in the same monorepo" (to be addressed in the next docs slice).

**Deferred remediation:**
- When the second consumer of the schema appears (e.g., `@usetheo/rag-worker` for async ingestion, `@usetheo/rag-cli` for admin), extract the schema to `@usetheo/rag-schema` and update both `@usetheo/rag` and `@usetheo/rag-api` to consume it. Estimated cost: 1 slice (~5 tasks).
- Until then, the coupling is documented here and surfaced in `/review` reports for visibility.

## When to revisit

- A second package needs to consume `@usetheo/rag/vectorstore`. Rule of 3 triggers extraction at the third.
- The lib is split off from the monorepo as a standalone publishable package.
- Drizzle ORM ships a breaking change to the `pgTable` return shape and the coordinated bump becomes painful.

## References

- Review finding F-arch-1 — `.claude/knowledge-base/reviews/r4-api-collections-pg-review-2026-06-05.md`
- Plan ADRs D1 + D10 — `.claude/knowledge-base/plans/r4-api-collections-pg-plan.md`
- `architecture.md § 6` — "leaky abstractions" anti-pattern that this ADR knowingly accepts
- `Unbreakable Rule 11` (YAGNI) — anchors the "Rule of 3" deferral until a second consumer materializes
