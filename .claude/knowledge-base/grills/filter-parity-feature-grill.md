---
slug: filter-parity
generated_by: roadmap-feature
milestone_id: M4
date: 2026-06-23
status: completed
trigger: Meilisearch feature cross-check (2026-06-23) — "Filtering, faceting and sorting"
---

# Feature grill — M4 Metadata-filter parity + `$not`

## Q1 — What is this feature and why now?

Expose the metadata-filter operators the **library already implements** (`$ne`, `$nin`, `$or` in `filter-composer.ts:178-226`) over the HTTP API + SDK + OpenAPI, and add a new `$not` negation operator. **Why now:** code audit (vs Meilisearch) found the HTTP handler rejects `$ne`/`$nin`/`$or` with `422 unsupported_operator` (`retrievals.ts:64-72`) even though the lib supports them — a lib↔API inconsistency that caps retrieval precision, the floor of RAG quality. Cheap, bug-shaped win.

## Q2 — Dependencies?

**None.** Independent of the answer-quality chain (M0/M1/M2). Most of the surface already exists in the lib; this is boundary work + one new operator. Can ship anytime.

## Q3 — Definition of Done?

See ROADMAP.md § M4. Headline: HTTP accepts `$ne`/`$nin`/`$or`; new `$not` in composer + schema; a **parity test** asserting HTTP operator-set == library operator-set (anti-drift guard); SDK + OpenAPI updated; integration tests vs real pgvector per operator.

## Q4 — Top 2 new risks?

1. **Operator-set drift recurs** between lib and HTTP → mitigated by the parity test that fails on divergence.
2. **`$not`/`$or` enable more expensive JSONB predicates** → mitigated by keeping the existing depth cap (8) + the number-typed guards already in the composer.

## Scope decision (user, 2026-06-23)

Chosen: **Parity + `$not`** (expose existing lib operators + add negation). `$exists`/`$regex` deliberately OUT (YAGNI).
