# Discovery Plan: Ingest Robustness — document versioning, external_id re-ingest, granular lifecycle webhooks

> **Version 1.0** — Investigate how the reference projects model (a) a document version field, (b) upsert/re-ingest by a stable identity with hash-based change detection, and (c) a granular `resource.action` webhook event taxonomy, so the M11 blueprint can lock: the `version` field shape (scalar counter vs chain), the external_id-driven update-in-place algorithm (skip-if-unchanged / update+bump-if-changed), and the event-naming convention for `document.ready` / `document.failed` / `document.version_created`. Blueprint output: `ingest-robustness-blueprint.md`.

**Slug:** `ingest-robustness`
**Owner:** paulohenriquevn
**Created:** 2026-07-03
**Time budget:** 5h (per-project breakdown in ADR D1)

## Context

M11 (Ingest robustness pack, `ROADMAP.md`) is an EXTEND-not-reinvent milestone: a pre-flight code audit (2026-07-03) confirmed theo-rag ALREADY ships HMAC-SHA256 signed webhooks (`packages/api/src/server/webhooks/webhook-signing.ts`), worker-emitted lifecycle webhooks (`webhook-delivery-writer.ts` → `document.status_changed`), and two idempotency axes with return-existing + race recovery (`packages/api/src/server/handlers/documents.ts:279-324` — `sha256_hash` + `idempotency_key`). The three genuine gaps are (1) a `version` column on `documents` (absent), (2) an `external_id`-driven re-ingest path (external_id is uniquely-indexed but has no return/update path), and (3) granular event types. Before locking the M11 ADRs (version shape; update-in-place vs immutable chain; event naming), this plan reads the prior art. Respects `.claude/rules/architecture.md` (DIP, the handler orchestrates the store), `.claude/rules/testing.md` (deterministic dedup tests), `.claude/rules/parsimony-ladder.md` (reuse the existing signed-delivery + ON-CONFLICT infra; hashlib-grade change detection needs no new dep).

## Objective

Decide, with cited prior art, the `version` field shape, the external_id re-ingest algorithm, and the granular webhook event names for theo-rag M11.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for r2r + llama-index + stripe-node
- [ ] Recommendations section provides at least one concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/ingestion/`, `.../storage/docstore/`, `.../tests/ingestion/`, `.../pyproject.toml` | The only reference with a concrete upsert/dedup ingestion strategy (hash-based change detection) — the algorithm M11's external_id re-ingest copies |
| `.claude/knowledge-base/references/r2r/` | `py/shared/abstractions/document.py`, `py/pyproject.toml` | Reference for the document `version` field shape (scalar) |
| `.claude/knowledge-base/references/stripe-node/` | `src/resources/Events.ts` | The gold-standard `resource.action` webhook event taxonomy that grounds the granular event names |
| `.claude/knowledge-base/references/inngest-js/` | `packages/inngest/src/types.ts` | Second event-naming convention (lowercase dot-notation) to cross-check stripe |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/{anthropic-sdk,openai-node,langgraph,bullmq,pg-boss,mcp-typescript-sdk}/` | Not ingestion-versioning or webhook-taxonomy libraries — irrelevant to the three techniques |
| `.claude/knowledge-base/references/*/{dist,build,.venv,node_modules}/` | Build artifacts |
| theo-rag's OWN webhook signing / idempotency code | Already shipped + audited; the blueprint EXTENDS it, discovery does not re-derive it |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index: 2.5h (the upsert algorithm — the deepest technique), r2r: 1h (version field — one read), stripe-node + inngest: 1.5h (event taxonomy).

**Rationale:** the external_id re-ingest algorithm is the highest-risk decision (update-in-place semantics), so llama-index's `DocstoreStrategy` gets the deepest dive; the version field is a one-line read; the event taxonomy needs two sources to cross-check the convention.

**Alternatives considered:** equal split (wastes budget on the trivial version read); llama-index-only (loses the stripe event-naming grounding).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 retries with different query variants, mark it BLOCKED "Fase A exhausted" and continue. Do NOT pad.

**Stop condition — per project (mandatory):** On budget exhaustion, mark remaining questions BLOCKED "budget exhausted". If every remaining question is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` — never `BLUEPRINT_COMPLETE` from a blocked state.

**Anti-pattern:** NEVER fabricate Fase B answers to close a Fase-A-exhausted question (Unbreakable Rule 3).

**Consequences:** the loop stops on budget exhaustion; blocked questions surface in the blueprint.

### D2 — Investigation depth + the theo-rag-already-ships boundary

**Decision:** Read each cited file end-to-end at the hotspot (Fase B). Explicitly record what theo-rag ALREADY has (signed webhooks, 2 idempotency axes) as the boundary the blueprint must NOT re-derive — the blueprint's job is to design the 3 gaps ON TOP of the existing infra.

**Rationale:** the milestone's whole risk is scope creep into reinventing shipped infra (Rule 9). Naming the boundary keeps the blueprint honest.

**Consequences:** the blueprint's comparison table has an explicit "theo-rag already ships this" column.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — grep/ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What shape is r2r's document `version` field — a scalar (counter/string) or an immutable version chain? Is it stored on the response? | techniques | `.claude/knowledge-base/references/r2r/py/shared/abstractions/document.py` | `grep -n 'version' references/r2r/py/shared/abstractions/document.py` | Read `document.py:189` + surrounding class: capture `version: str` type + that it is a scalar on `DocumentResponse` (not a chain) | Field name + type + "scalar, not a chain" verdict → grounds theo-rag's `version: integer default 1` decision, cited |
| Q2 | How does llama-index's ingestion pipeline upsert — how does it DETECT a changed document (hash) and decide skip vs update-vs-delete? What are the strategy modes? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py` | `grep -n 'DocstoreStrategy\|_handle_upserts\|existing_hash\|UPSERTS' .../ingestion/pipeline.py` | Read `pipeline.py:242-259` (`DocstoreStrategy` enum: UPSERTS / DUPLICATES_ONLY / UPSERTS_AND_DELETE) + `:469` (`_handle_upserts` — compare stored hash, skip if equal, delete+re-run if differ) | The skip-if-unchanged / update-if-hash-differs algorithm + strategy modes → grounds theo-rag's external_id re-ingest (same external_id + sha256 differs → bump version), cited |
| Q3 | What webhook event-naming convention do stripe-node + inngest-js use, and does it support `document.ready` / `document.failed` / `document.version_created`? | techniques | `.claude/knowledge-base/references/stripe-node/src/resources/Events.ts`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/types.ts` | `grep -nE "type: '[a-z_.]+'" references/stripe-node/src/resources/Events.ts \| head`; `grep -n 'name:' references/inngest-js/packages/inngest/src/types.ts` | Read `Events.ts:1299` (`charge.succeeded`), `:2397` (`invoice.payment_failed`), `:739` (`account.application.authorized`); `types.ts:677` (lowercase dot-notation recommendation) | The `resource.action` convention + past-tense action verb → grounds `document.ready` / `document.failed` / `document.version_created`, cited both sources |
| Q4 | How does llama-index deterministically test the upsert/dedup (same doc re-run → 0 new nodes)? | tests | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/ingestion/test_pipeline.py` | `grep -n 'def test_.*dedup\|def test_.*upsert' references/llama-index/llama-index-core/tests/ingestion/test_pipeline.py` | Read `test_pipeline.py:230` (`test_pipeline_dedup_duplicates_only` — run docs → 3 nodes; re-run same → 0 nodes) + `:252` (dedup within a batch) | The deterministic re-run-yields-no-new-work test shape → the pattern theo-rag mirrors (re-ingest same sha256 → no-op; same external_id + new content → version bump), cited |
| Q5 | Does the upsert change-detection pull any special runtime dependency, or only stdlib hashing? | deps | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py`, `.../schema.py` | SKIP Fase A (text-shape). Read the import block `pipeline.py:1-15` + `grep -n 'sha256\|hashlib' .../schema.py` | Read `pipeline.py:10` (`from hashlib import sha256`) + `schema.py:624` (`sha256(...).hexdigest()`) | "stdlib hashlib only, no extra runtime dep" → confirms M11's zero-new-dep constraint (theo-rag already computes sha256_hash), cited |
| Q6 | What test runner + config do llama-index + r2r use for the ingestion tests? | tools | `.claude/knowledge-base/references/llama-index/llama-index-core/pyproject.toml`, `.claude/knowledge-base/references/r2r/py/pyproject.toml` | SKIP Fase A (text-shape). Read the `[tool.pytest]` / dev-deps sections | Read `llama-index-core/pyproject.toml:19` (`pytest>=7.2`), `r2r/py/pyproject.toml:99,143-148` (`pytest>=8.2`, asyncio_mode) | Runner + version per project → theo-rag mirrors the deterministic-fixture pattern under vitest (not the tool), cited |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `references/{project}/{path}` in the row exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥1 hotspot OR 3 retries | After 3 empty retries, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥1 citation | Re-iterate Qx (1 retry max) |
| Per-project time budget | llama-index ≤ 2.5h, r2r ≤ 1h, stripe+inngest ≤ 1.5h | On exhaustion, mark remaining BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners populated | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR synthesizes decisions (version shape; external_id update-in-place algorithm; event naming)
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/ingest-robustness-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules — `architecture.md` (DIP), `testing.md` (deterministic tests), `parsimony-ladder.md` (reuse/zero-dep)
