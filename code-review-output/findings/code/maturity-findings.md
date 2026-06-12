# Maturity Findings — Phase 3 Code Review

**Agent:** maturity-detective
**Date:** 2026-06-11
**Target:** packages/api/src/ + packages/core/src/ (production code only)
**Files inspected:** 21 production files
**Findings:** 12 total (2 medium, 7 low, 3 info)

## Executive Summary

The codebase demonstrates mature engineering overall: strong DIP architecture, typed domain errors with `cause` preservation, well-structured DI via composition roots, and thorough inline documentation explaining WHY not just WHAT. The maturity signals below are concentrated in two areas: (1) copy-paste duplication in the API handler layer, and (2) a few type-safety gaps at inter-module boundaries.

No blocking issues. All findings are `category=maturity`, `severity_source=heuristic`.

## Findings by Subcategory

### Copy-Paste Duplication (4 findings, 1 medium + 3 low)

| ID | Severity | File | Line | Title |
|---|---|---|---|---|
| 158 | **medium** | `packages/api/src/server/handlers/documents.ts` | 397 | cancel-active-job pattern repeated 4x across documents.ts and documents-content.ts |
| 148 | low | `packages/api/src/server/handlers/documents.ts` | 331 | fetcher closure with size-guard repeated in POST /url and PUT /:id/url |
| 159 | low | `packages/api/src/server/handlers/documents-content.ts` | 17 | MAX_RAW_CONTENT_BYTES constant declared identically in two files |
| 160 | low | `packages/api/src/server/lib/url-safety.ts` | 102 | assertPublicUrl and assertPublicUrlPinned share ~90% identical logic |

**Remediation pattern:** Extract shared helpers:
- `tryCancelActiveJob(queue, doc)` for the cancel pattern (4 copies -> 1)
- `fetchWithSizeCap(pinnedUrl, maxBytes)` for the fetcher closure (2 copies -> 1)
- `validateAndResolveUrl(rawUrl, resolver)` as private helper for the two assertPublicUrl variants
- Move `MAX_RAW_CONTENT_BYTES` to `handlers/_internal/constants.ts`

### God Functions / Large Modules (2 findings, 1 medium + 1 low)

| ID | Severity | File | Line | Title |
|---|---|---|---|---|
| 175 | **medium** | `packages/api/src/server/handlers/documents.ts` | 228 | registerDocumentsRoutes spans 421 LOC |
| 183 | low | `packages/api/src/server/handlers/documents.ts` | 1 | documents.ts is 649 LOC — largest handler file by 3x |

**Remediation:** The file already split content routes to documents-content.ts. Apply the same pattern: extract PUT /:id/raw and PUT /:id/url (replace-content endpoints, lines 526-648) into their own module. Each individual route handler can be a named function.

### Missing Type Safety (2 findings, both low)

| ID | Severity | File | Line | Title |
|---|---|---|---|---|
| 176 | low | `packages/api/src/worker.ts` | 103 | PipelineCtx uses `unknown` for all 4 stage-output fields |
| 177 | low | `packages/core/src/domain/rerankers/local-reranker.ts` | 27 | pipelineInstance typed as `any` |

**Note:** PipelineCtx's `unknown` fields force unsafe casts (`as ChunkedDoc`, `as EmbeddedDoc`) in worker-stage-executor.ts. Using the actual types from `@usetheo/rag/pipeline` would let the compiler catch misuse. The `any` in local-reranker.ts is a pragmatic choice for dynamic import of an optional dependency; a local callable interface would remove 3 eslint-disable directives.

### Magic Literals (3 findings, all info)

| ID | Severity | File | Line | Title |
|---|---|---|---|---|
| 178 | info | `packages/api/src/worker.ts` | 214 | setInterval(500) poll interval without named constant |
| 181 | info | `packages/api/src/server/lib/url-safety.ts` | 58 | isPrivateIpv4 uses raw RFC numbers without named constants |
| 184 | info | `packages/api/src/server/handlers/documents-content.ts` | 20 | SUMMARY_MAX_CHARS = 50_000 without env-var override |

**Note:** The url-safety.ts magic numbers have adequate inline RFC comments. These are info-level because the documentation is present; named constants would improve scanability but are not critical.

### Inconsistent Error Handling (1 finding, low)

| ID | Severity | File | Line | Title |
|---|---|---|---|---|
| 182 | low | `packages/api/src/server/handlers/documents.ts` | 410 | 12 bare catch {} blocks across handler files silently swallow errors |

**Note:** Most are documented as "best-effort" operations (e.g., job cancellation). The concern is observability: even best-effort operations benefit from structured logging. The worker.ts demonstrates the correct pattern — `deps.logger.error(...)` inside catch blocks. The handler layer should follow the same discipline.

## What Was NOT Found (Positive Signals)

- **No vague variable names** in production code. The codebase uses descriptive names throughout (e.g., `pinned`, `rawContent`, `embedKey`, `callerMetadata`). The few `result` usages are in short scopes (2-3 lines) where the return value is immediately consumed.
- **No verbose boolean returns.** The guard-clause pattern (`if (...) return true; return false;`) in url-safety.ts is idiomatic for early-exit style.
- **No TODO/FIXME without context.** The single TODO found (token-bucket.ts:65) has a parenthetical tag `(EC-LRU)` linking it to an edge case.
- **No WHAT-comments.** Inline comments consistently explain WHY (e.g., RFC citations, edge-case rationale, plan references) rather than paraphrasing code.
- **Strong type discipline.** Only 1 `any` in production code (local-reranker.ts) and it is eslint-acknowledged. The rest of the codebase uses precise types.
- **Consistent error handling in the core package.** Domain errors (LoaderError, ChunkerError, EmbedderError, RetrieverError, RerankerError, LlmProviderError, PipelineError) are well-typed with `cause` preservation throughout.

## Aggregate Assessment

The duplication signals in the API handler layer (findings 148, 158, 159, 160) are the highest-value remediation targets. They are contained within the `packages/api/src/server/handlers/` directory and can be addressed by extracting 3-4 shared helpers without architectural changes. The god-function finding (175) is the natural follow-up: once shared helpers exist, the per-route handler bodies shrink, making the split into smaller modules trivial.
