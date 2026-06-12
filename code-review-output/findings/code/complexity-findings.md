# Complexity Scanner Findings

**Agent:** complexity-scanner
**Tool:** lizard 1.23.0 (`-l typescript`)
**Date:** 2026-06-11
**Target:** packages/core/src/ + packages/api/src/
**Threshold:** CC > 10 (McCabe 1976 NIST consensus)

## Summary

| Metric | Value |
|---|---|
| Total functions analyzed (incl. tests) | 1304 |
| Production functions (excl. \*.test.ts) | 378 |
| Production files analyzed | 89 |
| Average CC (production) | 3.68 |
| Functions CC > 10 (production) | 30 (7.9%) |
| Functions CC > 15 (production) | 10 (2.6%) |

## CC Distribution (production code)

| Range | Count | Percentage | McCabe Risk |
|---|---|---|---|
| 1-5 | 304 | 80% | Low risk (simple) |
| 6-10 | 44 | 11% | Moderate risk (manageable) |
| 11-15 | 20 | 5% | Moderate risk (needs attention) |
| 16-20 | 8 | 2% | High risk (refactor recommended) |
| 21+ | 2 | 0.5% | Very high risk (tool artifacts -- see below) |

## Assessment

The codebase is in good shape overall -- 91% of production functions have CC <= 10 (the McCabe consensus threshold), and the average CC of 3.68 is well within healthy bounds. The 30 functions exceeding CC=10 are concentrated in two areas:

1. **API handlers** (`packages/api/src/server/handlers/`) -- 12 functions with CC 11-17
2. **Core pipeline orchestrators** (`packages/core/src/domain/pipeline/`) -- 5 functions with CC 11-19

## Tool Artifacts (2 findings, severity=info)

Two CC readings are lizard TypeScript parser artifacts, not real complexity:

1. **url-safety.ts constructor CC=42** -- lizard lumps 6 standalone module-level functions into the `UrlSafetyError` constructor scope. True per-function CC ranges from 2 to 12. No action needed.
2. **createInMemoryDocumentsRepository CC=22** -- lizard lumps 8 methods in the returned object literal into one scope. Each method has CC 1-3. No action needed (this is a test-only in-memory store).

## Top 10 Most Complex Functions (real findings)

| CC | Function | File | Line | NLOC | Severity |
|---|---|---|---|---|---|
| 19 | createOpenAIEmbedder | packages/core/src/domain/embedders/openai-embedder.ts | 149 | 42 | medium |
| 17 | retrievals handler | packages/api/src/server/handlers/retrievals.ts | 127 | 81 | medium |
| 17 | worker handler | packages/api/src/worker.ts | 179 | 71 | medium |
| 17 | documents-content handler | packages/api/src/server/handlers/documents-content.ts | 94 | 50 | medium |
| 17 | documents handler @576 | packages/api/src/server/handlers/documents.ts | 576 | 53 | medium |
| 16 | createApp | packages/api/src/server/app.ts | 170 | 88 | medium |
| 16 | documents handler @455 | packages/api/src/server/handlers/documents.ts | 455 | 60 | medium |
| 16 | answers handler | packages/api/src/server/handlers/answers.ts | 61 | 77 | medium |
| 15 | resolvePool | packages/api/src/server.ts | 56 | 70 | medium |
| 15 | queryImpl | packages/core/src/domain/pipeline/query.ts | 17 | 29 | medium |

## Hotspot Analysis

### Hotspot 1: `packages/api/src/server/handlers/documents.ts`

This file contains **5 functions with CC >= 14** (lines 155, 229, 298, 455, 576). The document handlers accumulate branching from input validation, idempotency checks, status transitions, and error handling. This is the single highest-concentration complexity file in the codebase.

**Recommendation:** Extract shared validation (collection existence, idempotency, content-hash dedup) into a documents-service or shared validator module. Each handler should delegate to the service and handle only HTTP-level concerns.

### Hotspot 2: `packages/core/src/domain/embedders/openai-embedder.ts`

CC=19 for `createOpenAIEmbedder`. Commit df8175a (2026-06-11) explicitly refactored this from CC=26. The remaining CC=19 includes retry logic, batch splitting, error classification, and rate-limit handling.

**Recommendation:** Extract retry/backoff into a generic `withRetry(fn, opts)` helper. Extract batch-size logic into `splitBatches()`. This would bring the factory function to CC ~8.

### Hotspot 3: API handler layer (handlers/, worker.ts, server.ts)

8 of the top 10 complex functions are in the API layer. This is typical for handler code that mixes HTTP concerns (parsing, validation, response formatting) with business logic. The pattern is consistent -- these are not individually alarming but collectively suggest the handler layer would benefit from a service-layer extraction.

**Recommendation:** Introduce thin handler -> service -> repository layering for the most complex handlers (documents, retrievals, answers). The handlers parse and validate; the service orchestrates; the repository persists.

## Findings Registered in DB

- 2 info findings (tool artifacts)
- 21 medium findings (CC 11-19, McCabe consensus threshold)
- 0 high/critical findings (no function reaches CC >= 20 excluding tool artifacts)

All findings registered with `severity_source=consensus` (McCabe 1976 NIST) and `cc_value` as measured float.

## Methodology Notes

- **Tool:** lizard 1.23.0 with `-l typescript` language flag
- **Threshold:** CC > 10 triggers a finding per McCabe 1976 NIST consensus
- **Severity mapping:** CC 11-15 = medium, CC 16-25 = medium (high risk band), CC 26-50 = critical, CC > 50 = critical (untestable). No function in this codebase reaches the high/critical bands after excluding tool artifacts.
- **Known limitation:** lizard's TypeScript parser occasionally merges module-level functions into class constructor scope and object-literal methods into factory function scope. Two such cases identified and documented as info findings.
