# Changelog

Todas as mudanças notáveis deste projeto são registradas aqui.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/),
e este projeto adere a [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [Unreleased]

### Added
- **Multi-format loaders (`@usetheo/rag/loaders`)**: `Loader<TIn>` interface plus four factories — `createTxtLoader` (stdlib UTF-8 decode), `createUnpdfLoader` (PDF via `unpdf ~1.6`), `createRemarkMdLoader` (Markdown via `remark ^15` + `remark-parse` + `unified`), `createRehypeHtmlLoader` (HTML via `rehype ^13` + `rehype-parse`, strips `<script>`/`<style>`/`<noscript>`/`<template>`). Output shape `AsyncIterable<LoadedChunk>` with per-chunk `{sourceUri, chunkIndex, pageNumber?, headingPath?}` provenance metadata. `LoaderError` for fail-fast scenarios (empty PDF, encrypted PDF, parse failures) preserves `cause` and a structured `context` record. Fixtures committed in `tests/integration/loaders/fixtures/`; dogfood gate `loaded_chunks_count >= 4` validated by `bash scripts/dogfood-loaded-chunks.sh` (R1.1).
- **Contract layer (`@usetheo/rag/contract/*`)**: Zod schemas mirroring 32 in-scope endpoints of the the OpenAPI 3.1.0 spec. 8 modules — `_shared` (error envelope, pagination, MetadataValue + reserved-key/`$`-prefix rejection), `collection` (ex-partition per ADR D3), `document` (status 4-state per D5, `source_type` discriminated union per D11, mode union), `chunk` (ScoredChunk verbatim-shape from reference), `retrieval` (MetadataFilter Mongo-style with depth cap 8, top_k ≤100, query 1-8192 chars, strict-mode rejects `partition`), `webhook` (D12 strict payload sub-schemas + http/https URL guard + 8 event types incl. `reserved`), `element` (text/title/table/figure/code/caption discriminated union + bbox/char-index locations), `answer` (D6 rename from `/responses`, model required no-default). 8 subpath exports added to `package.json` per D1 (`@usetheo/rag/contract/{module}`).
- **ID factory** `src/core/_shared/id.ts`: `makeId(prefix)` + `IdSchema(prefix)` via `@paralleldrive/cuid2` (^2.2.0, ADR D2 + D10 pin), 24-char cuid2 + 2-4 char lowercase-alphanumeric prefix runtime guard.
- **Drizzle schema** `src/vectorstore/schema.ts`: 6 tables (collections, documents, chunks, embeddings, webhook_endpoints, webhook_deliveries) with pgvector 1536-dim custom type, HNSW cosine index, FK cascades, CHECK constraint enforcing `source_type=url ⇒ source_uri NOT NULL`, partial unique indexes (one-default collection, per-collection external_id).
- **Integration test suite** `tests/integration/`: 53 tests against `ankane/pgvector:v0.5.1` covering all 7 contract modules + schema introspection. `npm run test:integration` exercises real DB inserts/queries (vector similarity, metadata filters, FK cascades, CHECK constraint, UTF-8/emoji roundtrip, concurrent external_id collision, HNSW index usage under `enable_seqscan=off`).
- README inicial com visão de produto, casos de uso e descrição do pipeline RAG de 7 etapas.
- Boilerplate de projeto: `package.json` (`@usetheo/rag`, ESM, Node 20+), três `tsconfig` (root, contract, build), três configs Vitest (contract, integration, e2e), `eslint.config.ts`, `drizzle.config.ts` e `docker-compose.yaml` com pgvector — espelhando convenções do `@usetheo/memory`.
- Placeholders `src/index.ts` e `src/core/index.ts` para validar paths e exports.
- `CLAUDE.md` documentando decisões de stack travadas e perguntas em aberto (licença, posicionamento, voice, loaders, chunking, embedders, relação com `@usetheo/memory`, runtime cloud).
- `PRD.md` versionado na raiz do repositório, contendo a visão de produto autoritativa, requisitos funcionais (RF-001 a RF-020), requisitos não-funcionais, modelo de dados, APIs, roadmap (Fases 0-4) e estratégia competitiva (PRD intake).

### Changed
- `CLAUDE.md` atualizada para refletir o estado pós-R1.1: status atual bumped para 2026-06-03; R1.1 marcado Done com gate `loaded_chunks_count = 4` atingido; subpath exports atualizado (`@usetheo/rag/loaders` adicionado); componentes do pipeline detalhados (PDF unpdf, MD remark/unified, HTML rehype/unified, TXT stdlib, output shape `AsyncIterable<LoadedChunk>`, error contract `LoaderError`, ID factory `@paralleldrive/cuid2`); pergunta em aberto #3 (Loaders além de PDF) e #8 (IDs de domínio) movidas para "Perguntas resolvidas"; #2 (Subpaths futuros) anotada como pattern estabelecido; bloqueadores explícitos adicionados a #4 (R2.1), #5 (R2.2), #6 (R3.1 + R1.5). **Refuta cheerio** que era hipótese MVP — implementação real usou rehype por arch consistency com remark (R1.1).
- `CLAUDE.md` § Roadmap macro — 4 dogfood gates hardened de boolean / floor-de-1 para thresholds quantitativos: **R1.5** Pipeline orchestrator `e2e_pass == true` → `e2e_assertions_passing >= 3` (ingest valid + query top-1 + citation back); **R2.1** Hybrid retrieval `hybrid_outperforms_vector_only == true` → `hybrid_recall_at_5 - vector_recall_at_5 > 0.05` (5 pontos de recall@5 mensurável); **R2.4** Observability `traced_invocations_count >= 1` → `traced_spans_per_pipeline_invocation >= 7` (1 span por etapa do pipeline RAG); **R3.3** Streaming `delta_events_count >= 1` → `delta_events_count > 1 AND done_event_present == true AND first_delta_arrives_before_done == true` (garante streaming genuíno, não 1-shot disfarçado).
- Escopo deste repositório consolidado como **lib pura** `@usetheo/rag` — API REST, workers, dashboard e SDKs em outras linguagens, descritos no PRD, vivem em outros repositórios (PRD intake).
- Licença confirmada como MIT, espelhando a exceção do `@usetheo/memory` ao padrão Apache-2.0 do monorepo (PRD intake).
- Posicionamento travado: "Open-source RAG Infrastructure as a Service" (PRD §5.1) (PRD intake).
- Relação com `@usetheo/memory` travada como totalmente independente — sem deps cruzadas, sem código compartilhado, apenas espelho de toolchain (PRD intake).
- PDF parser do MVP travado como `unpdf` (sem interface plugável até o 2º caso concreto) (PRD intake).
- Chunking strategy travada como implementação própria heading-aware/recursive, sem dep `@langchain/textsplitters` (PRD intake).
- Tokenizer travado como `tiktoken` (native binding) (PRD intake).
- Embedders travados como três providers via interface `Embedder` (DIP) — `stub` (CI/testes), `openai` (produção), `local` (`@xenova/transformers`) (PRD intake).
