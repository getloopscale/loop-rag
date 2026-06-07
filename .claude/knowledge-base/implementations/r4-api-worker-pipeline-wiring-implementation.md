# Implementation: r4-api-worker-pipeline-wiring

**Plan:** `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.1
**Plan attestation:** `a044abb23eb17184abbcb84c99091f53c5693df70b3d2fff6636d938ab39a932`
**Plan-confidence verdict:** SHIPPABLE_WITH_CAVEATS (89.6)
**Deps-audit verdict:** PASS_WITH_CAVEATS (89)
**Edge-case absorption:** 5 MUST FIX, 6 SHOULD TEST, 6 DOCUMENT — all in plan v1.1
**Branch:** develop
**Started:** 2026-06-06

## Ordered task list (parsed from plan v1.1 Dependency Graph)

| ID | Title | Phase | Status | Files | Notes |
|---|---|---|---|---|---|
| T0.1 | Pre-flight checks | 0 | pending | (none — verification only) | Branch + tree + Postgres + OpenAI env baseline |
| T1.1 | parseStage extracted | 1 | committed | `packages/rag/src/pipeline/stages/parse-stage.ts` + types.ts + test | 4 RED tests GREEN |
| T1.2 | chunkStage extracted | 1 | pending | `packages/rag/src/pipeline/stages/chunk-stage.ts` + collect-chunks helper + test | 3 RED tests |
| T1.3 | embedStage extracted | 1 | pending | `packages/rag/src/pipeline/stages/embed-stage.ts` + TokenBucket interface + test | 7 RED tests (5 + 2 EC-6) |
| T1.4 | storeStage extracted (ON CONFLICT + EC-3) | 1 | pending | `packages/rag/src/pipeline/stages/store-stage.ts` + _internal/insert-chunks-embeddings.ts + _internal/pg-errors.ts (NEW, dup of api isForeignKeyViolation) + 2 test files | 9 RED tests (5 unit + 4 integration including EC-3 + EC-8) |
| T2.1 | ingestImpl thin orchestrator | 2 | pending | `packages/rag/src/pipeline/ingest.ts` + ingest.test.ts update | 9 RED tests incl. EC-10 + EC-3 propagation |
| T2.2 | IngestInput.doc_id required + whitespace guard (EC-4) | 2 | pending | `packages/rag/src/pipeline/types.ts` + ingest.ts guard | 3 RED tests (incl. EC-4) |
| T2.3 | In-tree consumers atomic update | 2 | pending | `packages/rag/tests/integration/pipeline/e2e.test.ts` + `packages/rag/scripts/dogfood-pipeline-e2e.sh` | Pre-INSERT documents row in test fixture |
| T3.1 | Worker switch routes to lib stages (EC-5 default throw) | 3 | pending | `packages/api/src/worker.ts` + worker.test.ts + worker-boot.test.ts | 5 RED tests incl. EC-5 |
| T3.2 | AbortController + setInterval status poll (EC-1 + EC-2 + EC-7 + EC-9) | 3 | pending | `packages/api/src/worker.ts` + worker.test.ts + NEW worker-pipeline-abort.integration.test.ts | 12 RED tests incl. EC-1/2/7/9 |
| T3.3 | tokenBucket consume relocated to embedStage | 3 | pending | `packages/api/src/worker.ts` (remove call) | Worker passes bucket via embedStage deps |
| T3.4 | listCompletedStages skip-on-retry usage REMOVED (Q6) | 3 | pending | `packages/api/src/worker.ts` | F-arch-4 superseded by Q2 |
| T4.1 | bootWorker drops LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER env check | 4 | pending | `packages/api/src/worker.ts` + worker-boot.test.ts | F-arch-1 gate removed |
| T5.1 | worker-pipeline integration test | 5 | pending | `packages/api/tests/integration/worker-pipeline.integration.test.ts` (NEW) | Real pgvector + stub embedder |
| T5.2 | worker-pipeline-abort integration test | 5 | pending | `packages/api/tests/integration/worker-pipeline-abort.integration.test.ts` (NEW; consolidates from T3.2) | Real pg + slow stub embedder + DELETE mid-flight |
| T5.3 | Dogfood s002 sub-case 5 (Goal SMART metric) | 5 | pending | `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` + expected.md | EC-11 timeout message; openai_cost_usd > 0 |
| T6.1 | CHANGELOG entries | 6 | pending | `CHANGELOG.md` | Added / Changed (BREAKING) / Removed / Fixed sections |
| T6.2 | R4.1.3 plan amendment (Risk 7 + 10 RESOLVED) | 6 | pending | `.claude/knowledge-base/plans/r4-api-documents-plan.md` | Just amend Accepted Risks |
| T6.3 | Backlog update (slice DONE) | 6 | pending | `.claude/knowledge-base/backlog.md` | Move to Recently completed |

**Total: 19 tasks across 7 phases.**

## Iteration log

(filled by halt-loop iterations)
