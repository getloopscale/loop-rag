# Implementation Summary — Retrieval Parity Pack (M10)

**Plan:** `knowledge-base/plans/retrieval-parity-pack-plan.md` (SHIPPABLE_WITH_CAVEATS 88.4)
**Blueprint:** `knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md` (SHIPPABLE 97.8)
**Milestone:** M10 (`ROADMAP.md`) · **Branch:** develop · **Date:** 2026-07-03
**Commits:** `74d859e` (core domain), `ebef8cb` (HTTP/SDK/analytics wiring + tests), `ec53016` (journaled migration 0014)

## What shipped

Three retrieval-surface knobs, exposed uniformly on `/v1/retrievals` + `/v1/answers` + SDK + OpenAPI + analytics. Zero new runtime dependencies.

| Knob | ADR | Behaviour |
|---|---|---|
| `recency_bias` | D1 | Additive exponential decay `score + (1-decay)**hoursSince(created_at)`; injected clock; default ~7-day half-life (`LOOPKNOWLEDGE_RECENCY_DECAY`); no mutate-on-read; `false` byte-identical to before. |
| `max_chunks_per_document` | D2 | Deterministic per-document hard cap over the retrieved set (llama-index postprocessor semantics — reduces, no re-query). |
| `content_type` (response) | D3 | String default `"text"`, sourced from chunk `metadata.content_type`; no migration (forward-compat seam for M13/M14). |

Both flag knobs were previously declared in `RetrieveParamsSchema` but fail-fast-rejected in `vector-retriever.ts`; M10 removed the fail-fasts and implemented the transforms. Order (retriever): `recency → map → cap`.

## Wiring triad per task

| Task | Caller (production path) | Integration test | Runtime metric |
|---|---|---|---|
| T1.1 `capChunksPerDocument` | `vector-retriever.ts` retrieve() | `tests/unit/retrievers/cap-per-document.test.ts` (5) + retriever integration | — |
| T1.2 cap wiring | retrievals + answers handlers → retriever/pipeline | `vector-retriever.test.ts` cap test | analytics `max_chunks_per_document` |
| T2.1 `created_at` SELECT | `build-retrieve-sql.ts` | DB-backed `vector-retriever.integration.test.ts` (12/12, real PG) | — |
| T2.2 `applyRecencyBias` | `vector-retriever.ts` retrieve() | `tests/unit/retrievers/recency-bias.test.ts` (6) | — |
| T2.3 recency wiring | both handlers + pipeline + cache key | retriever integration (reorders + false-identical) | analytics `recency_bias` + query_events column |
| T3.1/T3.2 `content_type` | vector + keyword + tavily retrievers; SDK response | `content-type.test.ts` (3) + retriever + api contract | — |
| T4.1 parity | — | `retrieval-parity.contract.test.ts` (2) — HTTP knob-set == library `RetrieveParams` knob-set | — |

## Validation evidence

- **typecheck:** 0 errors across all packages (`pnpm -r typecheck`).
- **tests:** core 574 contract + 14 new unit + 21 retriever integration + 256 DB integration (1 pre-existing failure — issue #64, confirmed at pre-M10 commit e970974, unrelated); api 753 + 2 parity; sdk 56; mcp 53. All M10 tests green.
- **DB-backed:** migration 0014 applied + journaled; `vector-retriever.integration.test.ts` 12/12 against real Postgres (:5433) proves the `created_at` SELECT.
- **code-quality:** PASS (score cap 100, zero hard/soft caps).
- **lint:** clean on all changed files (pre-existing warnings only in untouched auth/resource files).
- **deps:** zero new runtime dependencies (blueprint Q5 — pure TS arithmetic).

## Deviations from the plan

- **Combined order** (edge-case EC-4): implemented as `recency → cap` inside the retriever over the retrieved candidate set (not a re-query); documented in code + this summary. Within ADR D1/D2's stated acceptable design.
- **Pre-existing fixes** made opportunistically to unblock the clean typecheck gate: 3 tavily-web-search.test.ts strictness nits + a partial AnalyticsSink mock in answers-web-fallback.contract.test.ts. Small, test-only.

## Known pre-existing (not M10)

- Issue #64 — dogfood-gate exact-chunk-id semantic-recall fragility vs current OpenAI embeddings. Confirmed failing before M10.
