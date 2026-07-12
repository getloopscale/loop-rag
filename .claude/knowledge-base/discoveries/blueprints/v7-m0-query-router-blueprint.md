# Blueprint — ROADMAP-v7 M0: query-class router walking skeleton (heuristic, fail-closed)

## Research question

Where does a `QueryClassifier` plug into the answer/retrieval path to auto-select `strategy:'global'` for
global-sensemaking queries (else the default), always fail-closing to vector, behind an opt-in flag — with
the pipeline otherwise untouched?

## Finding: the strategy plumbing already exists — M0 adds classification + an auto-set intercept

Strategy is ALREADY selectable end-to-end (M23 / #100, 2026-07-11) and the dispatcher ALREADY fail-closes
global/graph → vector. M0 adds (a) a new `QueryClassifier` port + heuristic impl, and (b) an intercept that
auto-sets `strategy` when the caller omits it. No new retriever, no dispatcher change (Rule 9 / KISS).

### Load-bearing wiring points (file:line, verified)

| Piece | Location | Role for M0 |
|---|---|---|
| Strategy contract | `packages/core/src/contract/retrieval/strategy.ts:8` | `vector\|keyword\|hybrid\|graph\|global` — the values the classifier maps a class to |
| Answer handler | `packages/api/src/server/handlers/answers.ts:157-384`; schema `:62-92` (`strategy` default `'vector'` at `:69`) | intercept AFTER validation (`:179`), BEFORE `pipeline.answer` (`:323-327`): if strategy omitted, classify + set |
| Retrieval handler | `packages/api/src/server/handlers/retrievals.ts:134-279`; strategy at `:157`, `retriever.retrieve` at `:227` | same intercept shape before dispatch |
| Strategy dispatcher | `packages/api/src/server/providers/retriever-selection.ts:70-108` (`byStrategy[params.strategy ?? 'vector']` at `:98`) | UNCHANGED — the router feeds it a chosen strategy |
| Fail-closed wrappers | `retriever-selection.ts:36-51` (graph→vector) + `:92-93` (global→vector) | the router's global pick ALREADY fails closed to vector — M0's fail-closed invariant is inherited, not built |
| DIP template (Grader) | `packages/core/src/domain/graders/types.ts:17-37` + `graders/index.ts` + `llm-grader.ts`/`stub-grader.ts` + selector `packages/api/src/server/providers/grader-selection.ts:25-29` | the exact shape the new `QueryClassifier` port copies (interface + LLM/stub impls + explicit>default>undefined selector) |
| Injection slot | `packages/api/src/server/app.ts:181-185` (`CreateAppOptions`), `:367-369` (`selectGrader` in `buildPipelineDeps`), `:394` (threaded) | add `queryClassifier?` the same way |
| Metrics | `packages/api/src/server/store/analytics-sink.ts:15-47` (`QueryEvent` + `recordAnalyticsSafe`); answer-handler emit at `answers.ts:358-377` | emit `query_router_class` + `query_router_fallback` as new `QueryEvent` fields |
| Flag reader | `packages/api/src/graph-token-cap.ts:14-16` (`isEnvFlagTrue`) | reuse for `LOOPKNOWLEDGE_QUERY_ROUTER` (accepts `1`/`true`) |
| Strata (eval-only today) | `packages/core/src/domain/eval/types.ts:17` (`EvalStratum`) | the class labels; gold in `packages/core/eval/datasets/graphrag-v6-real.json` (M1's accuracy ground truth) |

**Confirmed:** NO runtime query classification exists today (grep classif/intent/route/queryClass/stratum →
only eval-harness + tests). M0 introduces the first runtime classifier.

## ADRs

- **ADR-M0-1 — new `QueryClassifier` port, heuristic impl (LSP-clean), following the Grader pattern.**
  *Rejected:* an LLM classifier now (that is M2 — walking-skeleton is heuristic first, YAGNI); hard-coding
  classification inside the handler (untestable, violates DIP).
- **ADR-M0-2 — intercept auto-sets strategy ONLY when the caller omitted it; explicit strategy always wins.**
  *Rejected:* overriding an explicit caller strategy (surprising, breaks #100's contract). The router is a
  default-filler, not an override.
- **ADR-M0-3 — reuse the existing global→vector fail-closed wrapper (no new fallback code).** The dispatcher
  already fails a global pick closed to vector (`retriever-selection.ts:92-93`). *Rejected:* a second
  fallback layer in the router (redundant, Rule 9).
- **ADR-M0-4 — opt-in `LOOPKNOWLEDGE_QUERY_ROUTER` via `isEnvFlagTrue`, off by default → answer/retrieval
  byte-identical when off.** *Rejected:* on-by-default (would silently change behavior for all callers).

## Coverage corners

- **Integration tests** — an integration test proving a global-shaped query with strategy OMITTED
  auto-selects `strategy:'global'` end-to-end (real path); a classifier error degrades to the default.
- **Dependencies** — none new. Reuses the dispatcher, the fail-closed wrappers, `isEnvFlagTrue`, the
  analytics sink, the Grader-port shape.
- **Tools** — the heuristic classifier (keyword/shape signals for aggregative-vs-factual), the analytics
  metric emit, the flag reader.
- **Techniques** — DIP port + selector (Grader template); default-fill intercept (not override); inherited
  fail-closed; opt-in flag.

## Key evidence citations

- Dispatcher + fail-closed: `packages/api/src/server/providers/retriever-selection.ts:70-108,36-51,92-93`.
- Answer intercept point: `packages/api/src/server/handlers/answers.ts:179,323-327`.
- DIP template: `packages/core/src/domain/graders/types.ts:17-37` + `packages/api/src/server/providers/grader-selection.ts:25-29`.
- Flag + metrics: `packages/api/src/graph-token-cap.ts:14-16`; `packages/api/src/server/store/analytics-sink.ts:15-47`.
- Strata + gold: `packages/core/src/domain/eval/types.ts:17`; `packages/core/eval/datasets/graphrag-v6-real.json`.
