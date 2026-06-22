# Discover Edge Case Review — r4-sdk-typescript

Date: 2026-06-22
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/r4-sdk-typescript-plan.md
Research questions analyzed: 6
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 2)

## MUST FIX

### EC-1: Q5 cites a non-existent test-config file (`openai-node/jest.config.ts`)
- **Affected question:** Q5 (tools)
- **Family:** Reference path / Citation
- **Scenario:** During `/discover-execute`, the executor opens `openai-node/jest.config.ts` to capture the test runner config. The file does not exist — openai-node has NO root jest/vitest config; its test entry is `package.json` `"test": "./scripts/test"` (jest `^29.4.0` dep) with helper scripts under `openai-node/scripts/` (`test`, `lint`, `build` verified present).
- **Impact:** A fabricated citation in the resulting blueprint → `/discover-confidence` hard cap `fabricated_citation` (INVALID), OR the question is marked BLOCKED "path not found" and the tools corner loses a key datapoint.
- **Suggested fix:** In Q5 replace `openai-node/jest.config.ts (or test config in package.json)` with `openai-node/package.json` (jest dep + `"test": "./scripts/test"`) + `openai-node/scripts/test` + `openai-node/scripts/lint`.

## SHOULD TEST

### EC-2: Q1/Q2/Q3 may read the `@deprecated` re-export shims instead of the real impl
- **Affected question:** Q1, Q2, Q3 (techniques)
- **Family:** Method / Interpretation
- **Scenario:** openai-node ships BOTH `src/core/error.ts` (real impl) and `src/error.ts` (`/** @deprecated Import from ./core/error instead */ export * from './core/error';`). Same for `src/streaming.ts`, `src/pagination.ts`, `src/resource.ts`. If the executor's Fase-A grep lands on the shim, Fase B reads a one-line re-export and produces a thin/empty answer.
- **Suggested halt-loop checkpoint:** Add "for openai-node techniques questions, the real implementation is under `src/core/*` (the matching `src/*.ts` files are `@deprecated` re-export shims — do NOT cite them); if a hotspot resolves to a 1-line `export * from './core/...'`, follow the re-export to `src/core/`."

## DOCUMENT

### EC-3: stripe-node has no SSE streaming (Q3 half-answer is expected)
- **Accepted risk:** Q3 already states "stripe has NO SSE (honest gap)". Stripe is not a streaming API; the SSE half of Q3 is answered by openai-node alone. This is by design, not a defect — recording so the executor does not loop hunting for a stripe SSE parser that does not exist (Unbreakable Rule 3 — honest gap over fabricated answer).

### EC-4: 6h time budget is notional for an LLM halt-loop, not wall-clock
- **Accepted risk:** D1's "openai-node 3h / stripe 2h / inngest 1h" is a relative depth-allocation signal (read openai-node deepest), not a literal stopwatch. The real stop condition is per-question Fase-A exhaustion (3 retries) + per-project question completion. Documented so no one treats the hour figures as a hard timer.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 (shared EC-2) | 0 |
| Q2 | 1 | 0 | 1 (shared EC-2) | 0 |
| Q3 | 2 | 0 | 1 (shared EC-2) | 1 (EC-3) |
| Q4 | 0 | 0 | 0 | 0 |
| Q5 | 1 | 1 (EC-1) | 0 | 0 |
| Q6 | 0 | 0 | 0 | 0 |
| (plan-wide) | 1 | 0 | 0 | 1 (EC-4) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT (1 MUST FIX — absorbed into v1.1 below)
