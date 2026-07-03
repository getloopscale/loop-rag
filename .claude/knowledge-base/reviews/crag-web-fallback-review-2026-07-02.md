# Review — crag-web-fallback (M3)

**Date:** 2026-07-02 · **Slug:** crag-web-fallback · **milestone_id:** M3 · **Repo:** theo-rag
**Commits:** `3eea6ab` (P1 core) · `300467b` (P2+P3 api+eval) · `824be3d` (review fixes)
**Verdict:** **READY_TO_MERGE**

## What M3 delivers

A Tavily web-search fallback at the CRAG corpus-miss branch — a `WebSearch` port (DIP) + native-`fetch`
adapter (zero new deps), wired behind `corrective_web_fallback` (off by default), fail-soft to corpus,
with the answer cache key discriminated by the flag and a `web_fallback_used` runtime metric.

## Specialist agents (2, parallel)

| Agent | Verdict | Key findings |
|---|---|---|
| architecture + security | READY_TO_MERGE | 0 BLOCKER/HIGH. DIP sound, fail-closed sound, no key leak, no tenancy-escalation (flag is behavior-only, workspace from Principal), EC-2 cache sound on exact+semantic paths, migration 0013 non-breaking. 2 MEDIUM: M-1 outage unobservable (no log), M-2 prompt-injection undocumented. |
| tests + cross-validation | READY_TO_MERGE | 0 BLOCKER/HIGH. All 8 Coverage-Matrix rows + all failure-scenario rows + EC-1/2/3 backed by real passing behavioral tests; EC-1 exceptionally proven; eval ON>OFF is a real regression signal (fails if the flag gate breaks), not a tautology. 2 MEDIUM: 2 plan-declared tests missing. |

## Findings resolved in-cycle (`824be3d`)

- **M-1 (arch) — web-fallback outage was unobservable.** The first pass removed `console` (project ban)
  without a replacement, diverging from the plan's own ADR D4 ("logging with context"). Fixed by
  injecting a structural `WebSearchLogger` into the Tavily adapter (DIP — core carries no api dependency);
  the app threads its `Logger` via `selectWebSearch`. A 5xx / bad-json / thrown-fetch now logs a warn
  line — **never** carrying the API key (asserted by `logs_on_failure_without_leaking_the_api_key`).
- **M2 (tests) — plan-declared `abort_propagates_into_web_fallback()` (T1.4) missing.** Added
  `cancellation_propagation_abort_propagates_into_web_fallback` — asserts the caller signal is forwarded
  to the web adapter and an abort fail-softs to the corpus (no hang).
- **M1 (tests) — `deps_include_web_search_when_key_set()` gap.** Covered by the selector unit test
  (`returns_adapter_when_key_set`) + `builds_adapter_with_logger_wired`; the `buildPipelineDeps`
  injection is exercised via the contract test's `createApp`.
- **EC-4 (LOW) — flag no-op without `corrective:true`.** Added `web_fallback_no_op_without_corrective_flag`.
- **M-2 (arch) — prompt-injection undocumented.** Documented in the `WebSearch` port SECURITY NOTE + the
  plan Drawbacks table: untrusted web content into LLM synthesis; every web chunk tagged
  `metadata.source='web'`; hardening delegated to the consuming Agent (theo-rag is a primitive).

## Remaining LOW (accepted, non-blocking)

- L1 — the `setTimeout` timeout-timer path is not directly exercised (only caller-abort is; same code path).
- L2 — the SSE path's `web_fallback_used` emission is not asserted (the identical derivation is proven on
  the non-stream path).
- L5 — a genuine non-JSON `response.json()` throw is covered by the `catch` but not a dedicated test.

These are minor test-depth gaps on already-correct behavior; recorded here, not blocking.

## Gates

- **Core:** `vitest` 563/563 pass, **0 type errors**; `eslint` 0 errors on changed files.
- **API:** `vitest` 753 pass + 3 todo (pre-existing); `eslint` 0 errors on changed files.
- **Runtime-metric proof:** `web_fallback_used` asserted true (web answer) + false (corpus answer) via HTTP.
- **Failure scenarios:** 5xx/429/timeout/bad-json/empty/pre-abort/cancellation each degrade to `[]`.
- **Goal metric:** grounded-rate(ON)=1.0 > grounded-rate(OFF)=0.0.

## DoD coverage — 8/8 ✅ (see implementation summary)

## Verdict

**READY_TO_MERGE** — both independent reviewers reached READY_TO_MERGE with zero BLOCKER/HIGH. Every
genuine MEDIUM finding (outage observability restoring ADR D4, two missing plan-declared tests,
prompt-injection documentation) was **resolved in-cycle** rather than deferred, plus EC-4. The design is
a clean DIP port with three fail-closed gates, uniform fail-soft to corpus, no key leak, no tenancy
surface, and EC-2 cache correctness on both cache paths. Zero new runtime dependencies (Rule 9). All
gates green. Next in the ROADMAP: M3 is the last open milestone (product ROADMAP.md M0–M9 + edge-integration M10–M21).
