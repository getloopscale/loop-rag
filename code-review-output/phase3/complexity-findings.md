# Complexity Scanner Report -- Phase 3

**Agent:** complexity-scanner
**Tool:** lizard (multi-language cyclomatic complexity analyzer)
**Date:** 2026-06-10
**Target:** packages/core/src/, packages/api/src/
**Severity source:** consensus (McCabe 1976 NIST thresholds)

## Summary

| Metric | Value |
|---|---|
| Total functions analyzed | 1302 |
| Functions with CC >= 10 | 34 |
| Unique files with CC >= 10 | 25 |
| Files inspected | 89 |
| Total findings | 35 |
| Critical (CC >= 26) | 2 |
| High (CC 16-25) | 8 |
| Medium (CC 10-15) | 23 |
| God-file findings (>500 LOC) | 2 |

## Severity Thresholds (McCabe 1976 NIST Consensus)

| CC Range | Severity | Risk Level |
|---|---|---|
| 1-10 | none | simple, low risk |
| 11-15 | medium | moderate risk |
| 16-25 | high | high risk, difficult to test |
| 26-50 | critical | very high risk, error-prone |
| >50 | critical | untestable |

## Critical Findings (CC >= 26)

### 1. `UrlSafetyError.constructor` -- CC=42
- **File:** `packages/api/src/server/lib/url-safety.ts:40`
- **NLOC:** 78
- **Analysis:** Exhaustive switch/case mapping URL validation reasons to human-readable detail strings. While each branch is trivial, the sheer number of cases (42 paths) makes this function untestable in isolation and fragile to extend.
- **Remediation:** Replace switch/case with a `Record<Reason, string>` lookup table. This reduces CC to ~2 while preserving the same behavior.

### 2. `createOpenAILlmProvider` -- CC=26
- **File:** `packages/core/src/domain/llm-providers/openai-llm-provider.ts:85`
- **NLOC:** 58, spans lines 85-207
- **Analysis:** Factory function handling configuration validation, streaming vs non-streaming response paths, token counting, and error mapping. Multiple nested conditionals compound complexity.
- **Remediation:** Extract streaming logic into a `handleStreamResponse` helper, configuration into a `resolveConfig` function, and error mapping into a dedicated mapper.

## High Findings (CC 16-25)

| CC | Function | File | Line | NLOC |
|---|---|---|---|---|
| 22 | `createInMemoryDocumentsRepository` | `packages/api/src/server/store/documents-store.ts` | 97 | 65 |
| 19 | `createOpenAIEmbedder` | `packages/core/src/domain/embedders/openai-embedder.ts` | 149 | 42 |
| 17 | handler (anonymous) | `packages/api/src/server/handlers/retrievals.ts` | 127 | 81 |
| 17 | handler (anonymous) | `packages/api/src/worker.ts` | 179 | 71 |
| 17 | handler (anonymous) | `packages/api/src/server/handlers/documents-content.ts` | 79 | 50 |
| 17 | handler (PATCH) | `packages/api/src/server/handlers/documents.ts` | 570 | 52 |
| 16 | `createApp` | `packages/api/src/server/app.ts` | 170 | 88 |
| 16 | handler (anonymous) | `packages/api/src/server/handlers/answers.ts` | 61 | 77 |

**Common pattern:** Handler functions in `packages/api/src/server/handlers/` (hot path) combine input validation, business logic delegation, and response formatting in a single function body. Extracting validation into schema-based validators (e.g., Zod `.parse()`) would reduce CC significantly.

## Medium Findings (CC 10-15)

| CC | Function | File | Line |
|---|---|---|---|
| 15 | `resolvePool` | `packages/api/src/server.ts` | 56 |
| 15 | `queryImpl` | `packages/core/src/domain/pipeline/query.ts` | 17 |
| 14 | handler (POST list) | `packages/api/src/server/handlers/documents.ts` | 454 |
| 14 | `createOrReturnCached` | `packages/api/src/server/handlers/documents.ts` | 163 |
| 14 | handler (GET by slug) | `packages/api/src/server/handlers/documents.ts` | 520 |
| 14 | handler (GET list) | `packages/api/src/server/handlers/documents.ts` | 306 |
| 14 | handler (PUT) | `packages/api/src/server/handlers/documents.ts` | 237 |
| 14 | `transaction` | `packages/api/src/server/store/documents-store-pg.ts` | 143 |
| 14 | `measureDepth` | `packages/core/src/contract/retrieval/metadata-filter.ts` | 39 |
| 13 | `chunk` | `packages/core/src/domain/chunkers/heading-aware-chunker.ts` | 85 |
| 13 | `recursiveSplit` | `packages/core/src/domain/chunkers/recursive-character-chunker.ts` | 101 |
| 13 | `mergeSplits` | `packages/core/src/domain/chunkers/recursive-character-chunker.ts` | 60 |
| 13 | `listDeliveries` | `packages/api/src/server/store/webhook-endpoints-store-pg.ts` | 210 |
| 13 | `findUnsupportedOperator` | `packages/api/src/server/handlers/retrievals.ts` | 101 |
| 12 | `ingestImpl` | `packages/core/src/domain/pipeline/ingest.ts` | 64 |
| 12 | stage executor | `packages/api/src/worker-stage-executor.ts` | 98 |
| 12 | `composeNode` | `packages/core/src/domain/retrievers/filter-composer.ts` | 72 |
| 11 | `answerImpl` | `packages/core/src/domain/pipeline/answer.ts` | 30 |
| 11 | `verifyWebhookSignature` | `packages/api/src/server/_internal/webhook-signing.ts` | 50 |
| 11 | `listByDocumentId` | `packages/api/src/server/store/chunks-store.ts` | 57 |
| 10 | `composeOperator` | `packages/core/src/domain/retrievers/filter-composer.ts` | 170 |
| 10 | `listByDocumentId` | `packages/api/src/server/store/chunks-store-pg.ts` | 44 |
| 10 | `list` | `packages/api/src/server/store/webhook-endpoints-store-pg.ts` | 147 |

## God-File Findings (>500 LOC)

### `packages/api/src/server/handlers/documents.ts` -- 642 LOC
- Contains 6 handler functions with CC >= 14 (max CC=17)
- Handles all document CRUD operations in a single module
- **Remediation:** Split into per-operation modules

### `packages/api/src/worker.ts` -- 529 LOC
- Main handler at CC=17
- Orchestrates multiple pipeline stages with extensive branching
- **Remediation:** Extract stage-specific handlers; use dispatch map pattern

## Hotspot Analysis

The `packages/api/src/server/handlers/` directory is the primary complexity hotspot:
- 5 of 8 high-severity findings are in handler files
- `documents.ts` alone contributes 6 findings (5 medium + 1 high)
- These are in the HTTP hot path, meaning complexity directly impacts request latency debugging

The `packages/core/src/domain/chunkers/` directory has 3 medium findings, but these are algorithmic in nature (text splitting) where some complexity is inherent.

## Methodology

- **Tool:** lizard v1.x (cyclomatic complexity via control flow graph)
- **Threshold:** CC > 10 per McCabe 1976 NIST consensus
- **Severity mapping:** CC 11-15 = medium, 16-25 = high, 26-50 = critical, >50 = critical (untestable)
- **All severity_source values:** `consensus` for CC-based findings, `heuristic` for LOC-based god-file findings
- **CC=10 boundary:** Included as medium findings for visibility; these are at the threshold and may not require immediate action
