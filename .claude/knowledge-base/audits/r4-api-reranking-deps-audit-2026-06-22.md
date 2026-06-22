# Deps Audit: r4-api-reranking

**Date:** 2026-06-22
**Mode:** plan-bound:r4-api-reranking
**Verdict:** PASS
**Hard caps triggered:** [] (none)

## Summary
- Plan `## Dependencies` section PRESENT — declares **no new runtime dependency**. `@usetheo/rag/rerankers` is an existing export of the present `@usetheo/rag` workspace dep; `@huggingface/transformers` is already in `packages/core` optionalDependencies (dynamic-imported only by the opt-in `createLocalReranker`); the stub default needs nothing.
- New deps: 0. Vulnerabilities: 0 (pnpm audit --prod → "No known vulnerabilities found", exit 0).

## Plan validation (Mode 2)
| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `@usetheo/rag` (`rerankers`) | Existing | yes (workspace:*) | yes | n/a | OK |
| `@huggingface/transformers` | Existing (optionalDependency, opt-in) | yes (^3.0.0) | yes | n/a | OK |

No manifest change. Per Unbreakable Rule 9, nothing reinvented. Proceed to /plan-confidence.
