# Plan SEED: R1.5 Pipeline orchestrator (ingest + query)

> **Version 0.1 SEED — NOT YET IMPLEMENTABLE.** This plan is a SEED stub that records (a) the R1.4 review caveat F-tests-1 (OpenAI semantic gate end-to-end) that R1.5 MUST absorb, and (b) the open question #6 (CLAUDE.md — LLM provider for answer API) that BLOCKS R1.5 per the CLAUDE.md note: "bloqueia R3.1; decidir ANTES de R1.5 porque o orchestrator precisa saber se injeta LLM via DIP". Will be promoted to a real `to-plan` invocation once #6 is resolved.

## Status

**BLOCKED on CLAUDE.md pergunta em aberto #6** (LLM provider for answer API):
- Does R1.5 expose `generateAnswer()`? Default provider? Interface plugável obrigatória?
- Per CLAUDE.md: "decidir ANTES de R1.5 porque o orchestrator precisa saber se injeta LLM via DIP".

## Pre-absorbed R1.4 review caveats

### F-tests-1 / F-xval-1 / F-wire-4 (MAJOR — deferred from R1.4 to here)

- **Issue:** R1.4 dogfood-gate.test.ts openai semantic branch seeds with `createStubEmbedder` for BOTH storage AND query (instead of using real OpenAI embeddings); the `score >= 0.7` semantic assertion is missing. Inline comment ack: *"For R1.4 scope we cover the PATH; production R1.5 orchestrates real embeddings end-to-end."*
- **Fix when R1.5 ships:** Pipeline orchestrator's e2e test seeds chunks with `createOpenAIEmbedder` embeddings AND queries with the same (or different) OpenAI-embedded text; asserts top-1 chunk_id matches + `score >= 0.7`.
- **Source:** `.claude/knowledge-base/reviews/r1-4-retrievers-review-2026-06-03.md § F-tests-1`
- **Trigger:** R1.5 dogfood gate `e2e_assertions_passing >= 3` per CLAUDE.md must include the semantic-recall assertion.

## Provisional scope (to be refined post-question-#6)

- `src/pipeline/ingest.ts` — compose loader → chunker → embedder → vectorstore.write
- `src/pipeline/query.ts` — compose embedder.embed(query) → retriever.retrieve → (optionally) LLM answer
- `src/pipeline/answer.ts` (depends on #6 decision) — LLM provider abstraction
- `src/pipeline/types.ts` — `Pipeline`, `IngestParams`, `QueryParams`, `QueryResult` interfaces
- E2E integration test in `tests/integration/pipeline/e2e.test.ts` exercising all 3 gates from CLAUDE.md R1.5 row:
  - (a) `ingest(file)` returns doc_id + chunk_count > 0
  - (b) `query(question)` returns top-1 chunk whose text contains answer fact
  - (c) citation back-references chunk_id

## Triggers for promotion to real plan

1. Project owner resolves CLAUDE.md pergunta em aberto #6 (LLM provider + DIP shape)
2. Trigger sequence: `/discover-plan r1-5-pipeline-orchestrator` → discover-execute → confidence → `/to-plan r1-5-pipeline-orchestrator` → edge-case-plan → deps-audit → plan-confidence → implement → dogfood-validate → review

## Provisional dogfood gate (per CLAUDE.md Roadmap)

`e2e_assertions_passing >= 3` cobrindo (a) ingest(file) retorna doc_id válido + chunk_count > 0, (b) query(question) retorna top-1 chunk cujo texto contém o answer fact, (c) citation back-references o chunk_id exato — todas as 3 asserções em UM teste de integration `tests/integration/pipeline/e2e.test.ts`.

## R1.4 caveats also relevant for R1.5

- Default tokenizer DI (R1.3 F-arch-1 deferred — R1.4.x absorbs first; R1.5 should validate the pattern)
- OpenAI semantic recall pattern (F-tests-1 above)

## R1.4.x.1 breaking change to absorb (added 2026-06-03)

`composeFilter` signature changed in R1.4.x.1 (released as tag rc.6 post-merge):

- **BEFORE:** `composeFilter(filter: MetadataFilter | undefined, paramOffset: number): ComposedFilter` where `ComposedFilter = { where: string; params: unknown[] }`
- **AFTER:** `composeFilter(filter: MetadataFilter | undefined, builder: ParamBuilder): ComposedFilter` where `ComposedFilter = { where: string }` (no more `params` — they live in the builder)
- `ParamBuilder` is now PUBLIC; import from `@usetheo/rag/retrievers`

Caller pattern (R1.5 pipeline orchestrator will follow this when composing query SQL):

```ts
import { ParamBuilder, composeFilter } from '@usetheo/rag/retrievers';

const builder = new ParamBuilder();
const vecPh = builder.bind(pgvectorToSql(vec));   // $1
const { where } = composeFilter(params.filter, builder);  // $2, $3, ...
const collPh = builder.bind(collectionId);        // next $N
// ...
await pool.query(sql, builder.getParams());
```

Also: composer emits SQL fragments hardcoding the `c.` alias for the `chunks` table. R1.5 must alias `chunks AS c` in its SQL.

When this SEED is promoted to a real plan via `/to-plan`, refresh any pseudo-code that referenced the legacy `paramOffset` API.
