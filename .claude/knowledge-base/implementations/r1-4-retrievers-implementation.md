# Implementation Working Contract: r1-4-retrievers

**Plan:** `.claude/knowledge-base/plans/r1-4-retrievers-plan.md` v1.1
**Plan-confidence verdict:** SHIPPABLE_WITH_CAVEATS 89.6
**Deps-audit verdict:** PASS_WITH_CAVEATS (cap 89; inherited drizzle-kit GHSA sunset 2026-08-23)
**Edge-case absorption:** 10 ECs absorbed in v1.0 → v1.1
**Started:** 2026-06-03
**Branch:** develop

## Ordered task list

Per plan Dependency Graph: T0.{1..6} parallelizable → T1.{1,2} → T2.1 → T3.1 → T4.1.

| # | Task | Phase | Status | Files | TDD scenarios |
|---|---|---|---|---|---|
| 1 | T0.1 — F-arch-4 truncateToLimit cap 32→8 + cache initial slice | T0 | pending | `src/embedders/openai-embedder.ts` | `truncateToLimit_caps_at_8_attempts` |
| 2 | T0.2 — F-tests-1 process.env restore in T3.2 describe afterEach | T0 | pending | `tests/integration/embedders/openai-embedder.test.ts` | (no new test; discipline fix) |
| 3 | T0.3 — F-arch-6 + F-wire-1 promote `openai-tables.ts` + consume MODEL_TO_TOKENIZER + EC-7 type narrowing | T0 | pending | `src/embedders/openai-tables.ts` (mv from _internal/), `openai-embedder.ts`, `index.ts`, `__tests__/openai-tables.test.ts` (mv) | `openai_embedder_uses_MODEL_TO_TOKENIZER_for_default`, `MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding` |
| 4 | T0.4 — F-dom-3 defensive throw on `response.data.length !== truncated.length` | T0 | pending | `src/embedders/openai-embedder.ts` | `openai_embedder_throws_on_content_filter_mismatch` |
| 5 | T0.5 — F-core-1 CLAUDE.md `@xenova/transformers` legacy mark | T0 | pending | `CLAUDE.md` | (grep verification) |
| 6 | T0.6 — Add `pgvector ^0.2.x` dep + replace inline `vectorToSql` at 2 sites + EC-8 exact format smoke | T0 | pending | `package.json`, `package-lock.json`, `src/vectorstore/schema.ts`, `tests/integration/retrieval/retrieval.test.ts` | `pgvector_imports_and_toSql_works`, `pgvector_toSql_handles_floats` |
| 7 | T1.1 — Define `Retriever` + `VectorRetrieverOptions` + `RetrieverError` types | T1 | pending | `src/retrievers/types.ts`, `__tests__/types.test.ts` | `retriever_interface_compiles`, `retriever_error_preserves_cause_and_context` |
| 8 | T1.2 — `_internal/filter-composer.ts` (Mongo → SQL with EC-2/EC-5/EC-9 absorbed) | T1 | pending | `src/retrievers/_internal/filter-composer.ts`, `tests/integration/retrievers/_internal/filter-composer.test.ts` | 17 RED tests (Q1-Q17 per plan T1.2 TDD) |
| 9 | T2.1 — `createVectorRetriever` (EC-3/EC-4/EC-6/EC-10 absorbed) | T2 | pending | `src/retrievers/vector-retriever.ts`, `tests/integration/retrievers/vector-retriever.test.ts`, `tests/integration/retrievers/fixtures/seed-corpus.json` | 18+ RED tests per plan T2.1 TDD |
| 10 | T3.1 — Barrel + `@usetheo/rag/retrievers` subpath | T3 | pending | `src/retrievers/index.ts`, `package.json`, `__tests__/index.test.ts` | `subpath_resolves_factory_and_types`, `subpath_resolves_advanced_composer` |
| 11 | T4.1 — Dogfood gate (EC-1 redesigned identity path) + seed corpus + script | T4 | pending | `scripts/dogfood-retrieval.sh`, `tests/integration/retrievers/dogfood-gate.test.ts`, `fixtures.test.ts` | 4 named scenarios per plan T4.1 TDD |

## Per-task wiring triad expectations

- T0.{1..6}: pillar (a) bug-fix style on existing code, no new public exports; (b) integration tests already exist; (c) no new metric
- T1.1: pillar (a) consumed by T2.1; (b) contract tests; (c) n/a — types
- T1.2: pillar (a) consumed by T2.1; (b) `filter-composer.test.ts` integration; (c) n/a
- T2.1: pillar (a) producer-slice deferral (R1.5 will consume); (b) `vector-retriever.test.ts` integration; (c) `retrieval_top1_identity_recall` via dogfood
- T3.1: pillar (a) consumed by `@usetheo/rag/retrievers` subpath; (b) sanity test; (c) n/a
- T4.1: pillar (a) dogfood script invocation; (b) the test IS the gate; (c) evidence file proves observed

## Skipped SEPA (transparency)

Per plan token economics + R1.1/R1.2/R1.3 precedent, this implementation runs WITHOUT per-iteration SEPA Agent consultation. Rationale: (1) plan v1.1 has SHIPPABLE_WITH_CAVEATS 89.6 with zero hard caps; (2) edge-case-plan ran end-to-end with 10 ECs absorbed; (3) deps-audit verified pgvector NEW dep clean; (4) per-iter SEPA cost ~30-60k tokens not justified for this slice's risk profile. The plan itself + ADRs serve as the embedded SEPA brief. CRITICAL findings during halt-loop continue to HALT per cycle-implement.md.

## Halt conditions

Promise `IMPLEMENTATION_COMPLETE` emitted IFF:
- All 11 tasks status=`committed` OR `blocked` with reason
- `npm test` PASS, `npm run typecheck` PASS, `npm run lint` PASS
- `bash scripts/dogfood-retrieval.sh` → `retrieval_top1_identity_recall = 1`
