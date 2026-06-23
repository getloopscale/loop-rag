# Review — M0 self-rag-self-check (`self_check` → `Answer.confidence`)

**Date:** 2026-06-23
**Slice:** M0 Self-RAG groundedness self-check
**Implementation:** commit `6f1590a` → absorption `28eefc2`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, api-design, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 0 | 2 | 2 |
| tests | NEEDS_FIXES | 0 | 0 | 1 | 2 | 0 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 1 | 2 |
| api-design | READY_TO_MERGE | 0 | 0 | 0 | 3 | 2 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 0 | 1 |

0 BLOCKER, 0 HIGH across all five. The wiring reviewer explicitly verified the make-or-break hop (the `createAnswerPipeline` factory forwards `deps.grader` to `answerImpl`/`answerStreamImpl`) and that one shared `LlmProvider` instance backs both the pipeline and the grader. Cross-validation confirmed all DoD claims TRUE (Unbreakable Rule 3) and zero new runtime deps.

## Resolution (absorbed 2026-06-23 — commit `28eefc2`)

| Finding | Sev | Action |
|---|---|---|
| tests — failure-scenario row 4 ("regen generate() throws") untested | MEDIUM | **FIXED** — added `test_self_check_regen_generate_throws_is_failsoft` (regen LLM throws → first answer kept, confidence unset, no crash) |
| arch + tests — bare `catch {}` swallowed `AbortError`, contradicting plan failure-scenario row 3 ("abort rejects, not swallowed") | LOW | **FIXED** — the self-check `catch` in `answer.ts` + `answer-stream.ts` now re-throws `AbortError` (abort rejects); fail-soft only on genuine grader/regen failures. Added `test_self_check_abort_rejects_not_swallowed` |
| api-design — yes/no parse first-match-win mis-parses a buried verdict | LOW | **FIXED** — `parseBinary` now prefers a verdict anchored at the reply start (`/^\W*(yes\|no)\b/i`), falling back to the loose scan only if absent. Added `test_llm_grader_anchors_verdict_avoids_buried_mismatch` |
| api-design — `/v1/answers` 200 does not document `confidence` | LOW | **FIXED** — 200 description now documents `confidence` (`high`/`medium`/`low` + fail-soft) |
| api-design — `/v1/answers/stream` `done` frame `confidence` undocumented | LOW | **FIXED** — 200 description documents the `done`-frame `confidence` (`high`/`low`, no `medium` in stream) |
| arch — wiring-triad runtime-metric pillar absent (fail-soft is silent) | LOW | **DEFERRED to M2** — the answer pipeline is pure domain with no logger/metric injection (the `rerank` feature has no domain metric either; answer observability lives at the rc.31 API boundary which still logs the request). A dedicated groundedness/fail-soft counter belongs in the M2 eval harness, which is the milestone that measures self-check impact. Documented here as the honest deferral. |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| cross-val LOW — root `index.ts` barrel not edited (plan listed it) | **ACCEPTED** — consumers import via the `@usetheo/rag/graders` subpath (package.json exports); the root-barrel edit was an unnecessary plan over-specification. Verified resolution works (typecheck green). |
| api-design INFO — no-key dev deployment fail-softs `self_check` to unset confidence | **ACCEPTED** — correct ADR D3 behavior, documented in `grader-selection.ts`; the M2 eval must run against a real provider (already noted in the roadmap). |
| contract test names renamed vs plan literals | **ACCEPTED** — behavior-equivalent (threading + default-off + done-frame asserted). |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm -r test` → **core 389 / api 592 (+3 todo) / sdk 51** all green
- `pnpm -r typecheck` → core + api + sdk **Done**
- `pnpm -r lint` → exit 0
- `run_validation.py self-rag-self-check` → 0 fail (4 pass / 1 warn dogfood / 2 skip); `code_quality` PASS
- Zero new runtime dependencies; default off → existing callers byte-identical.

**Verdict: READY_TO_MERGE** — 0 BLOCKER/HIGH; the one MEDIUM (regen-throws test) + 4 actionable LOWs fixed; 1 LOW (runtime metric) deferred to M2 with rationale. The feature is fully wired end-to-end (factory-threading + shared LlmProvider verified), fail-soft, opt-in, and the confidence semantics match the blueprint (sync high/medium/low, stream high/low).
