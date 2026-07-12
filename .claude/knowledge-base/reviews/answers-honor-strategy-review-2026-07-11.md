# Review: answers-honor-strategy (M23)

**Date:** 2026-07-11
**Reviewers (spawned agents):** 3 parallel (architecture/fail-closed, tests/wiring, cross-validation/security) + 1 re-verification
**Findings:** 0 BLOCKER, 0 HIGH, 2 MEDIUM (both fixed), 1 LOW (fixed); remainder INFO
**Verdict:** READY_TO_MERGE

## Scope

M23 diff `be0ac1b..HEAD` (5 impl commits: 5b79e69, 88ea4fb, 1140c75, 18dedc8, fb29675) — threads a `strategy` field (`vector`/`keyword`/`hybrid`/`graph`) end-to-end through the answer/ask path: core pipeline (`queryImpl` stops hardcoding `'vector'`) → HTTP `/v1/answers` + `/v1/answers/stream` → SDK `answers` → MCP `ask`. Reuses the M22 dispatcher (`createDispatchingRetriever` + `graphWithVectorFallback`) already injected at the composition root; zero new runtime dependencies. Closes #100. Plan: `answers-honor-strategy-plan.md` (SHIPPABLE 96.0). Code-quality: PASS.

## Findings (all resolved before merge)

| Sev | File | Summary | Status |
|---|---|---|---|
| MEDIUM | `answers-stream-strategy.test.ts` | streaming test proved forwarding + clean-sequence but NOT the before-first-token ordering (D3) — the `capturingPipeline` stub bypassed real retrieval | **FIXED** fb29675 — new core unit test `resolves retrieval (with the selected strategy) before the first generated token` in `answer-stream.test.ts` pins `order === ['retrieve','generate']` + `strategy:'graph'` forwarded; re-verified RESOLVED by the arch reviewer |
| MEDIUM | plan `answers-honor-strategy-plan.md` | T1.2 Baseline/Evidence/Coverage cited a nonexistent `answers-stream.ts` cache-key call (the SSE route has no answer cache) — plan-prose inaccuracy, implementation correct | **FIXED** fb29675 — plan corrected: the streaming route does not cache; nothing to thread there |
| LOW | corrective path | strategy on the corrective rewrite/re-retrieve proven only transitively | **FIXED** fb29675 — `corrective-retrieve.test.ts` `test_corrective_reretrieve_preserves_strategy` asserts both the original and the re-retrieve carry `strategy:'graph'` |
| INFO | s016 | graph-answer sub-case can't distinguish graph-sourced vs vector-fallback text — identical to s015's inherent fail-closed limitation, transparently commented | Accepted (proves ask path selected graph, not 422, over a live graph) |
| INFO | `answers-stream.ts` | `...(req.strategy !== undefined ? ...)` guard is always-true post-`.default('vector')` — harmless defensive style | Accepted |

## Fail-closed correctness (the critical piece) — PASS

Traced: `answers.ts` `pipeline.answer({strategy})` → core `answerImpl` → `correctiveRetrieve(deps, q, opts)` → `queryImpl(deps, q, opts)` → `deps.retriever.retrieve({strategy})` where `deps.retriever` is the M22 dispatcher carrying `graphWithVectorFallback`. Empty graph / `RetrieverError` → vector fallback (inherited, M22 primitive UNTOUCHED — Rule 9). `correctiveRetrieve` forwards the same `opts` on the direct AND rewrite re-retrieve, so strategy is honored on both (now tested). Streaming resolves retrieval (incl. fallback) before the first token (`answer-stream.ts:32` awaits `correctiveRetrieve` before the `:43` generate loop) — pinned by the new unit test.

## Cache correctness (D2) — PASS

`answerCacheKey` already hashes `strategy` (`answer-cache.ts:78`); both non-streaming call sites now pass `strategy: req.strategy` (`answers.ts:205,272`); a test asserts distinct keys for graph vs vector. The SSE route does not cache (no cross-strategy stream-cache risk).

## Cross-validation (plan ↔ implementation) — PASS

All 9 Coverage Matrix gaps + tasks T0.1/T1.1/T1.2/T2.1/T3.1 map to commits; ADRs D1/D2/D3 match the implementation. No M22-style false claim in the code or CHANGELOG. Security/tenancy clean: `workspaceId` always from the Principal (never the body); `strategy` is an enum-closed retrieval selector (rejects `'ftp'` → 422) that only indexes `Record<RetrievalStrategy,Retriever>` — no injection, no tenancy impact. Scope boundary respected (only the M22 bounded dispatcher; no new multi-hop/agentic orchestration).

## Gates

- `pnpm -r test` — PASS (core 758, sdk 68, api 1309, mcp 59)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0
- `dogfood-run` — **DOGFOOD_PASS** (16 scenarios / 0 regressions), `s016-answers-strategy` 5/5 (graph store populated for the seeded collection + graph-strategy ANSWER via HTTP `/v1/answers` + SDK `answers.create` + MCP `ask`)
- `/code-quality` — PASS

## Handoff decision

READY_TO_MERGE. Next: `/release` (flips ROADMAP.md M23 [x] post-merge). No open follow-ups — all review findings resolved in-cycle.
