# Edge Case Review — r5-api-server-structure-reorg

Date: 2026-06-19
Tasks analyzed: 9 (T0.1, T1.1, T2.1–T2.5, T3.1, T4.1, T4.2, T5.1)
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

This is a behavior-preserving file-relocation slice; the relevant edge cases live entirely at the **import-graph boundary** (did the rewire reach every importer?), not at runtime data boundaries.

## MUST FIX

### EC-1: `packages/api/tests/` importers of moved modules are outside the rewire + zero-residual scope
- **Affected task:** T3.1 (rewire), T5.1 + Global DoD (zero-residual grep)
- **Family:** Integration / Format
- **Scenario:** 5 test files under `packages/api/tests/` import moved modules via old paths — `tests/integration/worker-pipeline.integration.test.ts`, `worker-drain.integration.test.ts`, `worker-pipeline-abort.integration.test.ts` (import `src/server/lib/graceful-drain.js`, `queue.js`), `tests/contract/documents-upload.contract.test.ts`, `documents.contract.test.ts` (import `src/server/lib/file-to-text.js`, `sha256-hash.js`, `url-safety.js`). The plan's T3.1 "Files to edit" enumerated `src/**` importers and the Global-DoD zero-residual grep scoped only `packages/api/src packages/api/scripts packages/api/dogfood` — **`packages/api/tests/` was omitted.**
- **Impact:** After Phase 2 moves, these 5 test files would fail to resolve their imports → `test`/`test:integration` RED, and the zero-residual grep would falsely report "clean" while `tests/` still references dead paths. The Phase 5 gate would catch the test failures, but the grep gate would be wrong.
- **Suggested fix:** Extend T3.1 rewire scope and the zero-residual grep to include `packages/api/tests/`; add the 5 files to T3.1 "Files to edit".

## SHOULD TEST

### EC-2: ESM `.js` extension dropped on a rewired specifier passes typecheck but breaks runtime resolution
- **Affected task:** T3.1
- **Suggested test:** the existing `test:integration` suite already exercises real ESM module resolution (NodeNext) — assert it runs (not SKIP) at least once locally with `LOOPKNOWLEDGE_PG_URI` set so a dropped `.js` is caught; the contract suite (`pnpm test`) also resolves real imports for the moved unit tests. Already in the Phase 5 gate; just ensure integration is not silently SKIPped.

### EC-3: dynamic `await import('../../src/server/lib/file-to-text.js')` in a test is a string literal typecheck may not flag
- **Affected task:** T3.1
- **Suggested test:** `documents-upload.contract.test.ts:86` uses a dynamic `import()` with a string path — grep-based rewire (not type-checked) MUST catch it; assert via the zero-residual grep (EC-1 fix) that no `src/server/lib/` string survives in `tests/`.

## DOCUMENT

### EC-4: `webhook-delivery-writer.ts` placed in `webhooks/` rather than `persistence/`
- **Accepted risk:** Q1 already resolves this — it is webhook-subsystem-specific, not a generic PG helper. Cohesion (keep the subsystem whole) wins over layer-purity for a single-consumer file. No action; documented in the plan's Unresolved Questions.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T1.1 | 0 | 0 | 0 | 0 |
| T2.1–T2.5 | 1 | 0 | 0 | 1 |
| T3.1 | 3 | 1 | 2 | 0 |
| T4.1/T4.2 | 0 | 0 | 0 | 0 |
| T5.1 | (covered by T3.1 EC-1) | | | |

Validated absences (edge cases that do NOT apply): no `index.ts` barrels in `lib/`/`_internal/` (no re-export breakage); no tsconfig `paths` aliases (no alias breakage); no references in `packages/api/scripts` or root `scripts/`; `dogfood/` clean.

**Verdict:** PLAN NEEDS ADJUSTMENT (absorb EC-1 into v1.1; EC-2/EC-3 are reinforced assertions on the existing Phase 5 gate).
