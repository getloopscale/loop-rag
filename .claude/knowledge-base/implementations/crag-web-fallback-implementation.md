# Implementation — crag-web-fallback (M3)

**Slug:** crag-web-fallback · **milestone_id:** M3 · **Date:** 2026-07-02
**Plan:** knowledge-base/plans/crag-web-fallback-plan.md (SHIPPABLE_WITH_CAVEATS 84.4)
**Commits:** `3eea6ab` (Phase 1 core) · `300467b` (Phase 2+3 api + eval)
**Status:** IMPLEMENTATION_COMPLETE

## What shipped

A Tavily web-search fallback at the CRAG corpus-miss branch — a `WebSearch` port (DIP) +
native-`fetch` adapter (zero new deps), wired behind `corrective_web_fallback` (off by default),
fail-soft to corpus, with the answer cache key discriminated by the flag and a `web_fallback_used`
runtime metric.

## Task-by-task + wiring triad

| Task | Delivered | Tests | Wiring triad |
|---|---|---|---|
| T1.1 | `WebSearch` port + `WebSearchError` (`domain/web-search/types.ts`) | 2 | caller: T1.4; test: types.test; metric: n/a (contract) |
| T1.2 | Tavily adapter — native fetch, fail-soft to `[]`, per-result resilience (EC-3), truncation, timeout/abort, ScoredChunk map (D6) | 11 | caller: selectWebSearch; test: tavily-web-search.test (5xx/429/timeout/bad-json/empty/pre-abort/cancellation); metric: web_fallback_used |
| T1.3 | stub + `./web-search` subpath export | 2 | caller: tests + T3.1; test: stub-web-search.test |
| T1.4 | `PipelineDeps.webSearch?` + `AnswerOptions.corrective_web_fallback?` + corpus-miss branch (searches ORIGINAL question, EC-1) | 5 | caller: corrective-retrieve; test: corrective-retrieve.test (fires/off/no-port/empty/reretrieve-nonempty); metric: — |
| T2.1 | `selectWebSearch({env})` — Tavily iff `LOOPKNOWLEDGE_TAVILY_API_KEY`, else undefined (fail-closed, D5) | 4 | caller: app.ts; test: web-search-selection.test; metric: — |
| T2.2 | app.ts injection + flag zod + OpenAPI + AnswerOptions passthrough on `/v1/answers` (+ SSE), off by default (EC-4 documented) | 5 (contract) | caller: HTTP handler; test: answers-web-fallback.contract; metric: web_fallback_used asserted true/false |
| T2.3 | EC-2: `corrective_web_fallback` in `AnswerCacheKeyInput` + hash + all call sites; `web_fallback_used` on `QueryEvent` + column (migration `0013`) + emit on all 3 answer paths | 3 (cache) | caller: handlers; test: answer-cache.test; metric: the metric itself |
| T3.1 | Corpus-miss eval: grounded-answer rate ON (1.0) > OFF (0.0) — the Goal metric | 1 | n/a (eval) |

## Gates (Final Phase — Integration Validation)

- **Core:** `vitest` 560/560 pass, **0 type errors**. `eslint` 0 errors on changed files.
- **API:** `vitest` 752 pass + 3 todo (pre-existing), **0 lint errors** on changed files.
- **Runtime-metric proof:** `answers-web-fallback.contract.test.ts` observes `web_fallback_used === true`
  end-to-end when the answer is grounded on a web chunk, `false` on a corpus answer.
- **Failure scenarios:** `tavily-web-search.test.ts` exercises 5xx / 429 / timeout / bad-json /
  empty / pre-aborted / cancellation-propagation — each degrades to `[]` (fail-soft to corpus).
- **Goal metric:** `web-fallback.eval.test.ts` — grounded-rate(ON)=1.0 > grounded-rate(OFF)=0.0.

## DoD coverage (plan Coverage Matrix)

| # | DoD | Status |
|---|---|---|
| 1 | `/deps-audit` PASS — no critical CVE | ✅ zero new deps (native fetch, D2); audit PASS |
| 2 | `WebSearch` port behind flag + `LOOPKNOWLEDGE_TAVILY_API_KEY`, off by default | ✅ T1.1/T1.4/T2.1/T2.2 |
| 3 | Failure scenarios (timeout/5xx/rate-limit) | ✅ T1.2 fail-soft, tested |
| 4 | M2 eval shows web fallback improves grounded rate on corpus-miss | ✅ T3.1 |
| 5 | `pnpm -r test`/typecheck/lint green; CHANGELOG | ✅ suites green, CHANGELOG updated |
| 6 | Web results citable | ✅ `metadata.source='web'`, `document_name=url` (D6) |
| 7 | Cache correctness (EC-2) | ✅ T2.3 |
| 8 | Observability (wiring triad) | ✅ `web_fallback_used` metric + column |

## Deviations (honest)

- **Zero new runtime dependency** — the ROADMAP M3 line anticipated "the only new dep" (`@tavily/core`).
  Rule 9 + the parsimony ladder (native `fetch`, single endpoint) supersede that anticipation (ADR D2).
  `/deps-audit` reports no new dep — the DoD "no critical CVE" is satisfied trivially.
- **Adapter fail-softs silently** (no `console` — project bans it); the failure is observable at the
  boundary via `web_fallback_used` staying false + the answer lacking web chunks.
