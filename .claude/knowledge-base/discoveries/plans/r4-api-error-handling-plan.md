# Discovery Plan: Global app.onError for Postgres error classes (`r4-api-error-handling`)

> **Version 1.0** — Investigate how to add a GLOBAL Hono `app.onError` that maps unhandled Postgres error classes to HTTP statuses (23505 unique_violation → 409, 23503 foreign_key_violation → 422, 40001 serialization_failure / 40P01 deadlock_detected → 503 + Retry-After) as a safety net BELOW the existing per-handler mapping — without breaking the documents.ts business-logic recovery (23505 → 200 idempotent; 23503 collection-FK → 404). References: the project's own `pg-errors.ts` + handler call sites, and r2r's FastAPI global exception-handler precedent. Output: a blueprint locking the onError design, the generic pg-code extractor, the complement-not-replace contract, and the test matrix.

**Slug:** `r4-api-error-handling`
**Owner:** paulohenriquevn
**Created:** 2026-06-21
**Time budget:** 2h (per-project breakdown in ADR D1)

## Context

`packages/api/ROADMAP.md` lists `r4-api-error-handling` as PENDENTE: "Global `app.onError` p/ classes Postgres (23505→409, 23503→422, 40001/40P01→503); mapeamento por-handler existe (`shared/handler-errors.ts`); falta o `app.onError` global (Rule-of-3 atingida)". A 2026-06-21 code investigation confirmed: `pg-errors.ts` already walks the error cause-chain (`unwrapPgError`, `MAX_CAUSE_CHAIN_DEPTH=10`) and exposes `isUniqueViolation`/`isForeignKeyViolation` (constraint-specific); `documents.ts createOrReturnCached` catches 23505→200 (idempotent race recovery) + 23503 collection-FK→404 with EARLY RETURNS; no `app.onError` exists today, so any unhandled PG error in any other handler bubbles as a generic 500. Transactions that can raise 40001/40P01 already exist (`documents-store-pg.ts` FOR UPDATE, `webhook-reconciler` FOR UPDATE SKIP LOCKED, `collections-store-pg.ts`). The risk (Unbreakable Rule 9 + KISS): a naive global "23505→409" would convert documents.ts's 200 idempotent recovery into 409 — so the global handler MUST be a complement (fires only on UNHANDLED errors that reach it), never a replacement.

Cited project rules: `architecture.md` (the onError lives at the composition root / interface layer; the pg-code extractor stays in `persistence/`), `testing.md` (existing 200/404/409/422/503 contracts must stay green; new global-mapping behaviors get integration tests), Unbreakable Rule 8 (fail loud, structured error envelope), Unbreakable Rule 9 (reuse the existing `unwrapPgError` cause-walk; do not reimplement).

## Objective

Let `/to-plan` write an implementable plan that adds the global onError as a SAFETY NET without breaking existing per-handler contracts — deciding: the generic pg-code extractor API, the code→status map, the Retry-After policy for transient errors, the error envelope, and the complement-not-replace test matrix.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison populated for r2r (global exception-handler) + the project's own per-handler pattern
- [ ] Recommendations: ≥ 1 concrete decision per research question (extractor, map, Retry-After, envelope, complement contract)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/main/app.py`, `py/core/base/api/models` (exception types), `py/tests/integration` (error-status assertions) | Canonical global exception-handler → HTTP status mapping in a mature RAG API |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/{anythingllm,bullmq,inngest-js,pg-boss,llama-index}/` | Not HTTP-error-middleware domain |
| r2r retrieval/embedding internals | This slice is HTTP error mapping only |
| Retry/backoff at the DB driver level | The slice maps errors to status; it does NOT add transaction retry (separate concern — noted as a Drawback) |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r: 1.5h (the global-handler pattern + status map); project-source cross-read: 0.5h (pg-errors + call sites — already investigated).

**Rationale:** the technique is small and the project baseline is already mapped; the open question is the exact code→status map + the complement contract, both answerable from r2r + the project's own tests.

**Stop condition — per question:** 3 query-variant retries on empty Fase A → mark BLOCKED, continue. **Per project:** budget exhausted → mark remaining BLOCKED, continue; all blocked → emit `BLUEPRINT_BLOCKED`.

**Anti-pattern:** never fabricate a Fase B answer for an exhausted question (Unbreakable Rule 3).

### D2 — Investigation depth

**Decision:** Read r2r `app.py` exception handlers end-to-end; targeted read of the project's `pg-errors.ts` + documents.ts call sites (the complement-not-replace risk is the load-bearing finding).

**Consequences:** deeper spend on the complement contract (Q5), which is the decision `/to-plan` most needs.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad) | Fase B (deep) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r assert error→HTTP-status behavior in integration tests (the test shape we mirror for the global mapping)? | tests | `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py` | grep `status_code ==` / `R2RException` in the integration tests | Read the cases asserting 4xx/5xx to capture the assert shape | Table: scenario → asserted status → how raised |
| Q2 | What deps does r2r's global exception handling need (framework-native vs external)? Does the project's onError need anything beyond Hono-native `app.onError`? | deps | `.claude/knowledge-base/references/r2r/py/core/main/app.py` | grep `exception_handler` / imports in app.py | Read the handler registration; confirm framework-native (FastAPI) ↔ our Hono-native `app.onError` | Dep verdict: zero new deps (Hono `app.onError` is native) |
| Q3 | Where/how is the global handler registered relative to routes + middleware (ordering)? | tools | `.claude/knowledge-base/references/r2r/py/core/main/app.py` | grep `add_exception_handler` / `@app.exception_handler` | Read registration ordering vs router include | Composition-root placement rule for our `createApp` |
| Q4 | How does r2r map exception classes → status + body (the envelope + status table)? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/app.py` | grep `status_code` / `JSONResponse` in the handlers | Read each handler's status + content shape | Status map + envelope shape to mirror in our `{error, message}` |
| Q5 | What is the complement-not-replace contract — which per-handler PG catches MUST keep their early-return semantics so the global handler never overrides them? | techniques | (project source — real paths) `packages/api/src/server/handlers/documents.ts`, `packages/api/src/server/persistence/pg-errors.ts` | `ast-grep`/grep `isUniqueViolation`/`isForeignKeyViolation`/`throw err` in handlers | Read createOrReturnCached's 23505→200 + 23503→404 early returns; confirm they return BEFORE bubbling | List of per-handler catches preserved + the generic extractor API the global handler needs |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2 | Covered |
| Tools | Q3 | Covered |
| Techniques | Q4, Q5 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | every cited `references/{...}` path exists | mark Qx BLOCKED "path not found", continue |
| Per-question Fase A | ≥ 1 hotspot OR 3 retries | after 3 retries empty, BLOCKED "Fase A exhausted" |
| After answering Qx | blueprint section has ≥ 1 citation | re-iterate (1 retry) |
| Before promising complete | 4 corners populated AND Q5 yields the explicit complement-not-replace list | refuse promise, continue |

## Acceptance Criteria

- [ ] All research questions answered OR BLOCKED with reason
- [ ] 4 coverage corners populated
- [ ] Every references citation resolves
- [ ] ≥ 1 ADR synthesizing the onError design
- [ ] Q5 produces the complement-not-replace contract (which per-handler catches stay)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint at `.claude/knowledge-base/discoveries/blueprints/r4-api-error-handling-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100%
- [ ] ADRs reference a project principle (Unbreakable Rule 9 / architecture.md / testing.md)
