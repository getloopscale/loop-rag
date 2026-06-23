---
slug: self-rag-self-check
milestone_id: M0
created_at: 2026-06-23
goal: Add an opt-in self_check flag that grades answer groundedness and populates Answer.confidence, regenerating once when ungrounded.
---

# Plan: Self-RAG groundedness self-check (`self_check` → `Answer.confidence`) — M0

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 regen adds a corrective faithfulness instruction instead of re-running identical input; EC-2 `self_check` on `AnswerOptions` not `QueryOptions`; EC-3 regen re-extracts citations; EC-4/EC-5 documented) — Add an opt-in `self_check` flag to the answer pipeline: after generation, an injectable `Grader` (LLM-backed, reusing the existing `LlmProvider`) grades whether the answer is grounded in the retrieved chunks; the verdict maps to the existing-but-unused `Answer.confidence` (`high|medium|low`); on a "not grounded" verdict the sync path regenerates **once**, then flags `low` if still ungrounded. Wired through `POST /v1/answers` + `/v1/answers/stream` + the SDK + OpenAPI, mirroring the `rerank` flag. **Zero new runtime dependencies** (the grader calls the LLM we already inject). Implements M0 of `ROADMAP.md`, grounded in the discovery blueprint `crag-self-rag` (verdict SHIPPABLE_WITH_CAVEATS 89).

## Goal

> Enable `/v1/answers` callers to opt into a groundedness self-check so that answers carry a trustworthy `confidence` signal and ungrounded answers are regenerated once, measured by `pnpm -r test` green with stub-grader unit tests asserting grounded→`high`, ungrounded→regenerate→`medium`, ungrounded-at-limit→`low`.

## Context

The #1 RAG pain is hallucination — the model answers confidently from thin/irrelevant retrievals. Our pipeline (`packages/core/src/domain/pipeline/answer.ts`) generates with no critique loop, and `Answer.confidence` (`packages/core/src/contract/answer/answer.ts:31`, an optional `high|medium|low` enum) is **never populated**. The `crag-self-rag` blueprint (its Grader-port, prompts, confidence-mapping and slice-order ADRs) prescribes a `Grader` port + a groundedness self-check mapped to `confidence`, as injectable pipeline stages behind an opt-in flag — no LangGraph (Unbreakable Rule 9). This is M0: the cheapest, zero-new-dep hallucination defense and the keystone `Grader` port that M1 (CRAG corrective) reuses. The binary grader prompt is adopted verbatim from the blueprint (blueprint § T3-b).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/graders/types.ts` (NEW) | 0 | — | (NEW) `Grader` port + `GraderError` | DIP boundary — pipeline consumes the interface |
| `packages/core/src/domain/graders/llm-grader.ts` (NEW) | 0 | — | (NEW) `createLlmGrader(llmProvider)` — groundedness via `generate()` + yes/no parse | reuses existing `LlmProvider`; no new dep |
| `packages/core/src/domain/graders/stub-grader.ts` (NEW) | 0 | — | (NEW) `createStubGrader({grounded})` — deterministic for tests | configurable verdict; no I/O |
| `packages/core/src/domain/graders/index.ts` (NEW) | 0 | — | (NEW) barrel | exports `Grader`, `GraderError`, factories |
| `packages/core/src/domain/graders/llm-grader.test.ts` (NEW) | 0 | — | (NEW) RED tests: yes/no parse, prompt shape, fail-soft | — |
| `packages/core/src/domain/pipeline/types.ts` | ~95 | `(current)` | `PipelineDeps`, `AnswerOptions`, `AnswerDelta` | add `grader?: Grader` to `PipelineDeps`; add `self_check?: boolean` to `AnswerOptions`; add `confidence?: Confidence` to the `done` variant of `AnswerDelta` |
| `packages/core/src/domain/pipeline/answer.ts` | ~95 | `(current)` | `answerImpl` — query→generate→citations→Answer | when `opts.self_check && deps.grader`: grade groundedness → regen-once if ungrounded → set `confidence`; fail-soft if grader throws |
| `packages/core/src/domain/pipeline/answer.test.ts` | `(current)` | `(current)` | answer unit tests | add stub-grader cases (high/medium/low + grader-throws fail-soft) |
| `packages/core/src/domain/pipeline/answer-stream.ts` | ~52 | `(current)` | `answerStreamImpl` — stream deltas→citations→done | when `opts.self_check && deps.grader`: post-stream grade → emit `confidence` in the `done` delta (no regen in streaming) |
| `packages/core/src/domain/pipeline/answer-stream.test.ts` | `(current)` | `(current)` | stream unit tests | add: `done` carries `confidence` when self_check + stub grader |
| `packages/core/src/index.ts` | `(current)` | `(current)` | core barrel | export `./graders` subpath |
| `packages/core/package.json` | `(current)` | `(current)` | exports map | add `./graders` export |
| `packages/api/src/server/providers/grader-selection.ts` (NEW) | 0 | — | (NEW) `selectGrader({explicit?, llmProvider, env})` | mirrors `reranker-selection.ts`; default LLM-grader from injected llmProvider |
| `packages/api/src/server/providers/grader-selection.test.ts` (NEW) | 0 | — | (NEW) selection unit tests | explicit wins; default builds llm-grader |
| `packages/api/src/server/handlers/answers.ts` | `(current)` | `(current)` | `/v1/answers` handler + `AnswerRequestSchema` | add `self_check` to schema (default false) + OpenAPI; pass `self_check` into `pipeline.answer` |
| `packages/api/src/server/handlers/answers-stream.ts` | `(current)` | `(current)` | `/v1/answers/stream` handler | add `self_check` to schema + `AnswerStreamRequest`; pass into `pumpAnswerStream`→`answerStream`; SSE `done` frame carries `confidence` |
| `packages/api/src/server/app.ts` | `(current)` | `(current)` | `CreateAppOptions` + `buildPipelineDeps` | add `grader?: Grader` option; `selectGrader(...)` in `buildPipelineDeps`; pass to `createAnswerPipeline` |
| `packages/api/tests/contract/openapi.contract.test.ts` | `(current)` | `(current)` | OpenAPI contract test | (no route change — schema field only; no new path) |
| `packages/sdk/src/types.ts` | `(current)` | `(current)` | SDK `AnswerParams` + `AnswerDelta` | add `self_check?: boolean` to `AnswerParams`; add `confidence?` to the `done` variant of the SDK `AnswerDelta` mirror |
| `CHANGELOG.md` | `(current)` | `c133a74` | public contract | `[Unreleased] § Added` entry |
| `ROADMAP.md` | `(current)` | `4f1bbae` | milestone tracker | post-merge: `cycle-release` flips `## M0 — [ ]` → `[x]` (plan carries `milestone_id: M0`) |

### Current callers / dependents

- **Symbol:** `answerImpl` (`packages/core/src/domain/pipeline/answer.ts:30`) — called via `createAnswerPipeline().answer` (`pipeline/index.ts`); production caller: `handlers/answers.ts`. Gains `self_check` behavior (gated; default off → unchanged).
- **Symbol:** `answerStreamImpl` (`packages/core/src/domain/pipeline/answer-stream.ts:16`) — caller: `handlers/answers-stream.ts` via `pumpAnswerStream`. Gains `self_check` (gated).
- **Symbol:** `PipelineDeps` (`pipeline/types.ts`) — gains optional `grader?` (back-compat; absent → self_check is a no-op).
- **Symbol:** `AnswerDelta` `done` variant (`pipeline/types.ts:101`) — gains optional `confidence?`; consumers: `handlers/answers-stream.ts` SSE framing, SDK `streamSSE`.
- **Symbol:** `LlmProvider.generate` (`llm-providers/types.ts:72`) — reused by the grader; no change to the port.
- **Symbol:** `selectReranker` (`providers/reranker-selection.ts`) — the pattern `selectGrader` mirrors.
- **External (other repos):** the SDK `@usetheo/rag-sdk` `AnswerParams` (public) gains an optional field — additive, backward-compatible.

### Domain glossary

- **groundedness** — whether the generated answer is supported by the retrieved chunks (the Self-RAG ISSUP check). Binary yes/no.
- **Grader** — an injectable port that returns a binary verdict for a critique question (here: groundedness), LLM-backed, DIP — stubbable in tests.
- **fail-soft** — when the grader's LLM call fails, the answer is still returned (confidence left unset); the self-check never turns a successful answer into an error.
- **regen-once** — the sync path regenerates the answer at most one additional time when the first generation is ungrounded.

### Architecture boundaries affected

- New domain port `Grader` in `packages/core/src/domain/graders/` — the domain defines the interface; the LLM-backed impl satisfies it (DIP, `architecture.md § 2`). Injected at the composition root (`app.ts buildPipelineDeps`), never reached for globally.
- No inward dependency added: graders depend only on the `LlmProvider` port + contract types. The pipeline depends on the `Grader` port (optional).

## Prior Art & Related Work

- **Internal blueprint** `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89) — this plan implements the blueprint's Grader-port (D1), stages-not-graph (D2), verbatim-prompts (D3), confidence-mapping, and slice-order ADRs; blueprint § T2/T3 (Self-RAG reflection + groundedness prompt). Referenced as "blueprint § X" per-task.
- **Reference projects** (read-only): `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb` (the verbatim hallucination/groundedness grader prompt + the regenerate loop).
- **Internal pattern to mirror:** the `rerank` flag end-to-end wiring — `packages/core/src/domain/pipeline/query.ts:37` (lib gate), `packages/api/src/server/providers/reranker-selection.ts` (selection), `packages/api/src/server/handlers/answers.ts` (flag → pipeline).
- **External literature:** Self-RAG (Asai et al. 2023, `arXiv:2310.11511`) — the ISREL/ISSUP/ISUSE reflection framing.

## Objective

- [ ] Sub-goal 1 — a `Grader` port (DIP) + LLM-backed groundedness impl + stub, exported from `@usetheo/rag/graders`
- [ ] Sub-goal 2 — `answerImpl` runs the groundedness self-check (gated by `self_check`), regenerates once when ungrounded, sets `Answer.confidence`, fail-soft on grader error
- [ ] Sub-goal 3 — `answerStreamImpl` emits `confidence` in the `done` delta when `self_check` (no regen in streaming)
- [ ] Sub-goal 4 — `self_check` flag wired on `POST /v1/answers` + `/v1/answers/stream` + OpenAPI + the SDK
- [ ] Sub-goal 5 — deterministic stub-grader unit tests prove the high/medium/low mapping + fail-soft; zero new runtime deps

## ADRs

### D1 — `Grader` port reusing the existing `LlmProvider` (no port expansion)

**Decision:** introduce a `Grader` port with `gradeGroundedness(answer, chunks): Promise<boolean>`. The LLM-backed impl calls the existing `LlmProvider.generate()` with the verbatim groundedness prompt instructing a `yes`/`no` reply, and parses the first yes/no token. NO new method on `LlmProvider` (it has no structured-output API).

**Rationale:** DIP (`architecture.md § 2`) + blueprint § D1. Reusing `generate()` + parsing keeps zero new deps and does not expand the `LlmProvider` contract (KISS). The grader is the keystone port M1 reuses.

**Alternatives considered:** add a `generateStructured()` method to `LlmProvider` (rejected — expands a stable port for one consumer; YAGNI); a regex-only heuristic grader (rejected — groundedness needs the LLM's judgment).

**Consequences:** graders are stubbable; the LLM grader's only failure mode is the LLM call itself (handled fail-soft, D3).

### D2 — Map groundedness → existing `Answer.confidence`; regen-once on the sync path only

**Decision:** grounded+answered → `high`; grounded only after a regenerate → `medium`; ungrounded at the regen limit → `low`. The sync `answerImpl` regenerates at most once. The streaming path grades once post-stream and reports `confidence` in the `done` delta — it does NOT regenerate (the stream is already delivered).

**Rationale:** reuses the existing optional field (the blueprint's confidence-mapping ADR) — no contract expansion for the value. Regenerating a streamed answer would violate the single-stream contract; honest asymmetry over a leaky re-stream.

**Alternatives considered:** a new `groundedness_score` field (rejected — `confidence` already models this); regen in streaming (rejected — breaks the SSE contract); unbounded regen (rejected — cost/latency runaway, Unbreakable Rule 8).

**Consequences:** sync answers can self-correct once; streamed answers get a confidence flag but no auto-correction (documented).

### D3 — Self-check is fail-soft and opt-in

**Decision:** `self_check` defaults to **false** (existing callers unchanged). When true and the grader's LLM call throws, the answer is returned with `confidence` left unset — the self-check NEVER converts a successful answer into a failure.

**Rationale:** the grader is best-effort observability; a grader outage must not take down answering (Unbreakable Rule 8 — fail-soft for a non-critical enhancement). Opt-in respects existing behavior + cost.

**Alternatives considered:** fail the answer when the grader fails (rejected — turns an enhancement into a new outage surface); default-on (rejected — silently doubles LLM cost for every caller).

**Consequences:** adopting `self_check` costs an extra LLM call (documented in Drawbacks); a grader failure degrades gracefully to "no confidence signal".

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `self_check=true` adds ≥1 extra LLM call (cost + latency); regen-once can add a 2nd generation | Medium | Opt-in (default off); regen bounded to once; documented; M2 eval will quantify the cost/benefit | maintainer |
| Binary yes/no parse may mis-read a verbose LLM reply | Medium | Prompt instructs "respond with only 'yes' or 'no'"; parser matches the first yes/no token case-insensitively; fail-soft to unset on no match | maintainer |
| Groundedness is itself LLM-judged (non-deterministic) — confidence is a heuristic, not a guarantee | Medium | Document `confidence` as an LLM-graded heuristic; M2 eval measures its reliability; never claim it eliminates hallucination | maintainer |
| Streaming reports confidence but cannot regenerate (asymmetry vs sync) | Low | Documented in D2 + the handler description; callers needing auto-correction use the sync endpoint | maintainer |

## Unresolved Questions

- Q1 — Should `medium` be reserved for "grounded-after-regen" or also "grounded but low citation count"? **Resolved at plan time:** M0 uses only the groundedness verdict (high / medium-after-regen / low); citation-count heuristics are out of scope (YAGNI) until M2 data justifies them.
- Q2 — Should the grader use a cheaper model than the answer model? **Resolved:** reuse the injected `LlmProvider` default (no separate model selection in M0); a cheaper-grader-model option is a future tuning, not M0 scope.

## Dependencies

This plan adds **zero new runtime dependencies**. The `Grader` reuses the existing `LlmProvider` (OpenAI/stub) already injected into the pipeline. All test/build deps already exist in the monorepo.

| Package | Version | Scope | Rule 9 justification |
|---|---|---|---|
| (none new) | — | — | The groundedness grader is implemented against the existing `LlmProvider` port; no external package is added. New external deps (e.g. a dedicated grader model SDK) are explicitly out of scope for M0. |

## Dependency Graph

```
Phase 1 (Grader port + impls) ──▶ Phase 2 (pipeline wiring: answer + answer-stream)
                                          │
                                          ▼
                                   Phase 3 (API + SDK wiring: flags, selectGrader, OpenAPI)
                                          │
                                          ▼
                                   Phase 4 (Integration validation)
```

Phase 1 blocks Phase 2 (the pipeline imports the port). Phase 3 needs Phase 2 (the flag threads through the pipeline). Phase 4 is last.

---

## Phase 1: Grader port + implementations

**Objective:** stand up the injectable `Grader` port with an LLM-backed groundedness grader and a deterministic stub.

### T1.1 — `Grader` port + LLM groundedness grader + stub

#### Objective
Create `packages/core/src/domain/graders/` with the `Grader` port, `GraderError`, `createLlmGrader(llmProvider)` (groundedness via `generate()` + yes/no parse, fail-soft), and `createStubGrader({grounded})`; export via `@usetheo/rag/graders`.

#### Why this step (action + reasoning)
1. **What this step does** — defines the port + two impls (LLM, stub) + the verbatim groundedness prompt.
2. **Why it is necessary now** — Phase 2 wires the grader into the pipeline; the port + stub must exist first so the pipeline can be unit-tested deterministically (blueprint § D1).

#### Evidence
blueprint § D1 (Grader port) + § T3-b (verbatim groundedness prompt) + `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb` (hallucination grader). `LlmProvider.generate` signature at `packages/core/src/domain/llm-providers/types.ts:72`.

#### Files to edit
```
packages/core/src/domain/graders/types.ts — NEW: Grader port + GraderError
packages/core/src/domain/graders/llm-grader.ts — NEW: createLlmGrader (groundedness, yes/no parse, fail-soft)
packages/core/src/domain/graders/stub-grader.ts — NEW: createStubGrader({grounded})
packages/core/src/domain/graders/index.ts — NEW: barrel
packages/core/src/domain/graders/llm-grader.test.ts — RED tests first
packages/core/src/index.ts — export ./graders surface
packages/core/package.json — add ./graders exports entry
```

#### Deep file dependency analysis
- All grader files NEW; depend only on `LlmProvider` + contract types (`ScoredChunk`, `Answer`). `index.ts`/`package.json` gain the `./graders` subpath. Downstream: Phase 2 (`pipeline/answer.ts`, `answer-stream.ts`) import `Grader`.

#### Deep Dives
- `Grader` port: `gradeGroundedness(answer: string, chunks: ScoredChunk[]): Promise<boolean>` (+ optional `signal?: AbortSignal`).
- `createLlmGrader(llmProvider)`: builds messages [system: verbatim groundedness prompt + "respond with only 'yes' or 'no'", user: "Set of facts: {chunks.text joined} \n LLM generation: {answer}"], calls `generate()`, parses `/\b(yes|no)\b/i` first match → boolean. Empty chunks → `false` (can't be grounded in nothing). Parse miss → throw `GraderError` (caught fail-soft by caller).
- Invariant: the grader performs NO mutation; pure read + LLM call. Edge cases: empty answer, empty chunks, verbose reply, LLM throws (propagates — caller fail-soft).

#### Pseudo-code / Signatures
```pseudocode
interface Grader { gradeGroundedness(answer, chunks, opts?): Promise<boolean> }

function createLlmGrader(llm): Grader
  gradeGroundedness(answer, chunks, opts):
    if chunks.length === 0: return false
    msgs = [system(GROUNDEDNESS_PROMPT), user(`Set of facts:\n${facts(chunks)}\n\nLLM generation: ${answer}`)]
    res = await llm.generate(msgs, { signal: opts?.signal })
    m = res.text.match(/\b(yes|no)\b/i)
    if !m: throw new GraderError('ungradeable grader reply')
    return m[1].toLowerCase() === 'yes'
# Example
input:  answer="Paris is the capital", chunks=[{text:"France's capital is Paris"}] ; llm→"yes"
output: true (grounded)
```

#### Tasks
1. Define `Grader` + `GraderError` in `types.ts`.
2. Implement `createLlmGrader` (prompt + parse + empty-chunks guard).
3. Implement `createStubGrader({grounded})`.
4. Barrel + `./graders` export in `index.ts` + `package.json`.

#### TDD
```
RED:     test_llm_grader_returns_true_on_yes() — stub LlmProvider returning "yes" → true
RED:     test_llm_grader_returns_false_on_no() — "no" → false
RED:     test_llm_grader_parses_verbose_reply() — "No, the answer is not supported." → false
RED:     test_llm_grader_empty_chunks_is_not_grounded() — chunks [] → false, no LLM call
RED:     test_llm_grader_throws_on_ungradeable_reply() — reply with no yes/no → GraderError
RED:     test_stub_grader_returns_configured_verdict() — createStubGrader({grounded:true}).gradeGroundedness(...) → true
GREEN:   Implement the port + impls
REFACTOR: extract the facts-joiner if reused
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
The grader awaits a single LLM call and threads `opts.signal` to `generate()`; no shared mutable state across calls (each call has only locals). Cancellation propagation: an aborted `signal` passed to `gradeGroundedness` propagates to `generate()` (the provider re-throws AbortError unwrapped) — asserted via a stub LlmProvider that checks `signal.aborted`. No race surface beyond per-call locals.

#### Acceptance Criteria
- [ ] yes/no/verbose replies parse correctly; empty chunks → false (no LLM call); ungradeable reply → `GraderError`
- [ ] stub grader returns the configured verdict deterministically
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- --coverage` ≥ 90% on `graders/` (parse paths 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/graders/*.ts` each ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; files ≤ 500 lines

---

## Phase 2: Pipeline wiring (answer + answer-stream)

**Objective:** thread `self_check` through the pipeline — grade groundedness, regen-once (sync), confidence in the `done` delta (stream).

### T2.1 — `answerImpl` groundedness self-check + regen-once + confidence

#### Objective
When `opts.self_check && deps.grader`, grade the generated answer; if ungrounded, regenerate once and re-grade; set `Answer.confidence` (high/medium/low); fail-soft if the grader throws.

#### Why this step (action + reasoning)
1. **What this step does** — adds the critique loop to the sync answer path.
2. **Why it is necessary now** — this is the core M0 behavior; it needs the `Grader` port (Phase 1) and is what the API flag (Phase 3) toggles (blueprint § D2 + the confidence-mapping ADR).

#### Evidence
`packages/core/src/domain/pipeline/answer.ts:30` (current flow); `Answer.confidence` at `packages/core/src/contract/answer/answer.ts:31`; blueprint § D2 + the confidence-mapping and slice-order ADRs.

#### Files to edit
```
packages/core/src/domain/pipeline/types.ts — add self_check? to AnswerOptions (EC-2: answer-level, NOT QueryOptions); grader? to PipelineDeps
packages/core/src/domain/pipeline/answer.ts — self_check branch: grade → regen-once → set confidence; fail-soft
packages/core/src/domain/pipeline/answer.test.ts — RED tests (high/medium/low + fail-soft)
```

#### Deep file dependency analysis
- `types.ts` (from Baseline) gains `self_check?` + `grader?`. `answer.ts` (from Baseline) imports `Grader` (Phase 1) + `Confidence`. Downstream: `handlers/answers.ts` passes `self_check`.

#### Deep Dives
- After `generate()` + `extractCitations`: if `opts.self_check && deps.grader`: `grounded = await grader.gradeGroundedness(text, chunks, {signal})`. If grounded → `confidence='high'`. If not → regenerate (same messages) once → re-grade → grounded ? `'medium'` : `'low'`. Wrap the grader+regen block in try/catch → on throw, leave `confidence` unset (fail-soft, D3) + continue. Empty-corpus (no chunks) → skip self-check (nothing to ground in), confidence unset.
- Invariant: when `self_check` is false OR `deps.grader` absent, behavior is byte-identical to today (default off). Regen bounded to exactly one extra generation. Edge cases: grader throws, empty chunks, regen also ungrounded.

#### Pseudo-code / Signatures
```pseudocode
# after building `answer` (pre-return), when opts.self_check && deps.grader && chunks.length>0:
try:
  if await grader.gradeGroundedness(text, chunks, {signal}): confidence = 'high'
  else:
    # EC-1: add a corrective faithfulness instruction so regen differs meaningfully
    regenMsgs = [...messages, system("Your previous answer included claims not supported by the provided facts. Answer ONLY using the provided facts; omit anything unsupported.")]
    regen = await llm.generate(regenMsgs, generateOpts)   # one extra generation
    text2 = regen.text
    citations = extractCitations(text2, shortIdMap)        # EC-3: re-extract from regen text
    answer.answer = text2; answer.citations = citations
    confidence = (await grader.gradeGroundedness(text2, chunks, {signal})) ? 'medium' : 'low'
catch e: /* fail-soft: leave confidence unset */ log/ignore
# Example
input:  self_check=true, first gen ungrounded, regen grounded
output: Answer.confidence === 'medium', answer = regenerated text
```

#### Tasks
1. Add `self_check?` to `AnswerOptions` (EC-2: NOT QueryOptions) + `grader?` (PipelineDeps) in `types.ts`.
2. Implement the self-check + regen-once + confidence in `answer.ts`.
3. EC-1: on regen, append a corrective system message ("Your previous answer included claims not supported by the provided facts. Answer ONLY using the provided facts; omit anything unsupported.") before re-generating, then re-extract citations from the regenerated text (EC-3).
4. Fail-soft try/catch around the grader block.

#### TDD
```
RED:     test_self_check_grounded_sets_confidence_high() — stub grader grounded → confidence 'high', no regen
RED:     test_self_check_ungrounded_then_grounded_sets_medium() — grader no→yes, regen runs once → 'medium', answer = regen text
RED:     test_self_check_regen_uses_corrective_instruction() — (EC-1) the regen generate() call receives an extra corrective system message
RED:     test_self_check_regen_reextracts_citations() — (EC-3) regen text with different markers → Answer.citations + answer reflect the regenerated text (no stale mismatch)
RED:     test_self_check_ungrounded_at_limit_sets_low() — grader no→no → 'low', exactly one regen
RED:     test_self_check_grader_throws_is_failsoft() — grader throws → answer returned, confidence unset, no throw
RED:     test_self_check_off_is_unchanged() — self_check false → no grader call, confidence unset (byte-identical path)
GREEN:   Implement the branch
REFACTOR: extract the grade+confidence helper if it clarifies
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
The self-check block is sequential `await`s (grade → maybe regen → re-grade); no shared state beyond locals. Cancellation propagation: `opts.signal` is threaded into both `grader.gradeGroundedness` and the regen `generate()`; an abort mid-self-check propagates and the call rejects (asserted with an abort-aware stub). No concurrent writers.

#### Acceptance Criteria
- [ ] high/medium/low mapping correct; regen bounded to once; fail-soft on grader error; default-off path unchanged
- [ ] Pass: coverage ≥ 90% on `answer.ts` self-check branch (100% on the confidence mapping)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/pipeline/answer.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; file ≤ 500 lines

### T2.2 — `answerStreamImpl` post-stream groundedness → `done.confidence`

#### Objective
When `opts.self_check && deps.grader`, after the stream completes, grade groundedness on the accumulated text and emit `confidence` in the `done` delta (no regen in streaming). Extend the `AnswerDelta` `done` variant with `confidence?`.

#### Why this step (action + reasoning)
1. **What this step does** — brings the self-check to the streaming endpoint via the `done` event.
2. **Why it is necessary now** — M0 DoD covers `/v1/answers/stream`; streaming users need the confidence signal too (blueprint § D2 streaming asymmetry).

#### Evidence
`packages/core/src/domain/pipeline/answer-stream.ts:49-51` (citations+done yield); `AnswerDelta` `done` variant `pipeline/types.ts:101`; blueprint § D2.

#### Files to edit
```
packages/core/src/domain/pipeline/types.ts — add confidence? to the AnswerDelta 'done' variant
packages/core/src/domain/pipeline/answer-stream.ts — post-stream grade → done.confidence (fail-soft, no regen)
packages/core/src/domain/pipeline/answer-stream.test.ts — RED test
```

#### Deep file dependency analysis
- `types.ts` `AnswerDelta` `done` variant gains `confidence?: Confidence`. `answer-stream.ts` imports `Grader` + `Confidence`. Downstream: `handlers/answers-stream.ts` SSE `done` frame + SDK `AnswerDelta` mirror (Phase 3).

#### Deep Dives
- After the `for await` accumulates `fullText` + yields `citations`: if `opts.self_check && deps.grader && chunks.length>0`: `grounded = await grader.gradeGroundedness(fullText, chunks, {signal})` (try/catch fail-soft) → `confidence = grounded ? 'high' : 'low'` (no `medium` — no regen in streaming). Emit `{type:'done', id, trace_id, created_at, confidence}` (confidence omitted when self_check off or grader throws).
- Invariant: default-off → `done` delta unchanged (no `confidence` key). Edge cases: grader throws (omit confidence), empty chunks (omit).

#### Tasks
1. Add `confidence?` to the `done` variant in `types.ts`.
2. Post-stream grade in `answer-stream.ts`; attach to `done`; fail-soft.

#### TDD
```
RED:     test_stream_self_check_grounded_done_confidence_high() — stub grader grounded → done.confidence 'high'
RED:     test_stream_self_check_ungrounded_done_confidence_low() — ungrounded → done.confidence 'low' (no regen)
RED:     test_stream_self_check_off_done_has_no_confidence() — default off → done has no confidence key
RED:     test_stream_self_check_grader_throws_is_failsoft() — grader throws → done emitted without confidence, stream completes
GREEN:   Implement the post-stream grade
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
The grade runs after the stream loop fully drains (sequential); no interleaving with delta production. Cancellation propagation: `opts.signal` is threaded to the grader; an abort after the stream but during grading rejects the grader call and the generator surfaces it (fail-soft path still emits `done` without confidence only on a GraderError, not on abort). No shared mutable state.

#### Acceptance Criteria
- [ ] `done` carries `confidence` (high/low) when self_check on; omitted when off or grader throws
- [ ] Pass: coverage ≥ 90% on the `answer-stream.ts` self-check branch
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/pipeline/answer-stream.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; file ≤ 500 lines

---

## Phase 3: API + SDK wiring

**Objective:** expose `self_check` on both answer endpoints + OpenAPI + the SDK; inject the grader at the composition root.

### T3.1 — API wiring: `self_check` flag + `selectGrader` + `createApp`

#### Objective
Add `self_check` to `AnswerRequestSchema` (+ the stream schema + OpenAPI), pass it into `pipeline.answer`/`answerStream`, propagate `confidence` in the SSE `done` frame, and inject a `Grader` via a new `selectGrader` mirrored on `selectReranker` + a `grader?` `CreateAppOptions`.

#### Why this step (action + reasoning)
1. **What this step does** — makes the feature reachable over HTTP, with the grader wired at the composition root.
2. **Why it is necessary now** — the pipeline behavior (Phase 2) is inert until the API toggles it and injects a grader (blueprint § D1 composition root).

#### Evidence
Wiring map: `handlers/answers.ts` schema + `pipeline.answer` call; `handlers/answers-stream.ts` schema + `pumpAnswerStream`; `providers/reranker-selection.ts` (pattern); `app.ts` `CreateAppOptions` + `buildPipelineDeps`.

#### Files to edit
```
packages/api/src/server/providers/grader-selection.ts — NEW: selectGrader({explicit?, llmProvider, env})
packages/api/src/server/providers/grader-selection.test.ts — RED tests
packages/api/src/server/handlers/answers.ts — self_check in AnswerRequestSchema + OpenAPI + pass to pipeline.answer
packages/api/src/server/handlers/answers-stream.ts — self_check in schema + AnswerStreamRequest + pass through; SSE done frame carries confidence
packages/api/src/server/app.ts — grader? in CreateAppOptions; selectGrader in buildPipelineDeps; pass to createAnswerPipeline
```

#### Deep file dependency analysis
- `grader-selection.ts` NEW (mirrors `reranker-selection.ts`); default builds `createLlmGrader(llmProvider)`. `answers.ts`/`answers-stream.ts` add the flag + pass-through. `app.ts` wires `selectGrader` into `buildPipelineDeps`. The SSE `done` frame in `answers-stream.ts` already JSON-stringifies the delta (`event: done`, `data: <delta>`) — `confidence` rides along automatically once the delta carries it (T2.2).

#### Deep Dives
- `selectGrader({explicit, llmProvider, env})`: `explicit ?? createLlmGrader(llmProvider)`. (No env toggle needed in M0 — always LLM grader when a provider exists; stub used only in tests via `explicit`.)
- `AnswerRequestSchema`: add `self_check: z.boolean().default(false)` (+ `oz.boolean().optional()` in the OpenAPI schema + a note in the 200 description that `confidence` is populated when `self_check=true`).
- Invariant: `self_check` default false → existing API behavior unchanged. The grader is built from the same `llmProvider` already selected.

#### Tasks
1. Create `selectGrader` + test.
2. Add `self_check` to both request schemas + OpenAPI + descriptions.
3. Pass `self_check` into `pipeline.answer` / `answerStream`.
4. Add `grader?` to `CreateAppOptions`; wire `selectGrader` in `buildPipelineDeps`; pass to `createAnswerPipeline`.

#### TDD
```
RED:     test_select_grader_explicit_wins() — selectGrader({explicit: stub}) returns the stub
RED:     test_select_grader_default_builds_llm_grader() — with llmProvider, returns a Grader (gradeGroundedness defined)
RED:     test_answers_self_check_populates_confidence() — POST /v1/answers {self_check:true} with injected stub grader → response has confidence
RED:     test_answers_self_check_default_off_no_confidence() — POST without self_check → no confidence (unchanged)
RED:     test_answers_stream_self_check_done_confidence() — POST /v1/answers/stream {self_check:true} → done frame data carries confidence
GREEN:   Implement selection + wiring
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `self_check` accepted on both endpoints (default false); `confidence` populated on sync response + stream `done` when on; unchanged when off
- [ ] `selectGrader` mirrors `selectReranker` (explicit wins; default LLM grader)
- [ ] Pass: coverage ≥ 90% on `grader-selection.ts` + changed handler branches
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] Pass: size — every changed file ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green; typecheck + lint clean; files ≤ 500 lines

### T3.2 — SDK: `self_check` param + `done.confidence`

#### Objective
Add `self_check?: boolean` to the SDK `AnswerParams` and `confidence?: Confidence` to the SDK `AnswerDelta` `done` variant mirror; add a unit test.

#### Why this step (action + reasoning)
1. **What this step does** — lets SDK users opt into self-check and read the streamed confidence.
2. **Why it is necessary now** — M0 DoD includes the SDK; the SDK is the public client and must expose the new flag/field (blueprint Recommendation #8).

#### Evidence
`packages/sdk/src/types.ts` `AnswerParams` + `AnswerDelta` (the `done` variant mirror); the `Answer` type (from `@usetheo/rag/contract/answer`) already carries `confidence`.

#### Files to edit
```
packages/sdk/src/types.ts — AnswerParams.self_check?; AnswerDelta 'done' variant confidence?
packages/sdk/src/resources/answers.test.ts — RED test (self_check passes through; done carries confidence)
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `types.ts` (SDK) additive optional fields — backward-compatible. `answers.test.ts` extends the existing stream test. `Answer` already has `confidence` (no SDK change for the sync response type).

#### Deep Dives
- `AnswerParams` gains `self_check?: boolean`. The SDK `AnswerDelta` local mirror's `done` variant gains `confidence?: 'high'|'medium'|'low'`. Invariant: additive, optional — existing SDK callers unaffected.

#### Tasks
1. Add `self_check?` to `AnswerParams`.
2. Add `confidence?` to the SDK `AnswerDelta` `done` variant.
3. Test pass-through + done.confidence; CHANGELOG entry.

#### TDD
```
RED:     test_sdk_answers_create_sends_self_check() — client.answers.create({question,collection_id,self_check:true}) → body has self_check:true
RED:     test_sdk_stream_done_exposes_confidence() — fake SSE done frame with confidence → yielded done delta carries confidence
GREEN:   Add the fields
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `self_check` sent in the request body; `done` delta exposes `confidence`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/types.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `Grader` port + LLM groundedness + stub (Sub-goal 1) | T1.1 | new `@usetheo/rag/graders` |
| 2 | Sync self-check: grade → regen-once → confidence, fail-soft (Sub-goal 2) | T2.1 | `answerImpl` branch |
| 3 | Streaming self-check: `done.confidence` (Sub-goal 3) | T2.2 | `answerStreamImpl` post-stream grade |
| 4 | `self_check` on `/v1/answers` + `/v1/answers/stream` + OpenAPI (Sub-goal 4) | T3.1 | handlers + selectGrader + createApp |
| 5 | SDK `self_check` + `done.confidence` (Sub-goal 4) | T3.2 | SDK types |
| 6 | Deterministic stub-grader tests + zero new deps (Sub-goal 5) | T1.1, T2.1, T2.2, T3.1 | stub grader unit tests across layers |
| 7 | Confidence mapping high/medium/low (blueprint confidence-mapping ADR) | T2.1 | grounded / grounded-after-regen / ungrounded-at-limit |
| 8 | Fail-soft on grader error (ADR D3) | T2.1, T2.2 | try/catch → confidence unset |
| 9 | CHANGELOG (Unbreakable Rule 6) | T3.2 | `[Unreleased] § Added` |

**Coverage: 9/9 gaps covered (100%)**

> The post-merge ROADMAP.md M0 checkbox flip is performed by `cycle-release` (plan frontmatter `milestone_id: M0`), not by an implementation task — it is intentionally NOT a Coverage Matrix row.

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (every changed file ≤ 500 lines)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved — `self_check` defaults off; `grader?` optional; all additive
- [ ] Plan-specific: zero new runtime deps; high/medium/low mapping correct; fail-soft proven; default-off path byte-identical
- [ ] **Runtime-metric proof** — the Goal metric (stub-grader tests proving the confidence mapping) observed green in `pnpm -r test`
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The grader performs external I/O (an LLM call via `LlmProvider`). Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Grader LLM (`LlmProvider.generate`) | call throws (timeout / 5xx) | stub `LlmProvider`/grader that rejects | **fail-soft**: answer returned with `confidence` unset (sync) / `done` without confidence (stream); NO error surfaced (ADR D3) |
| Grader LLM | ungradeable reply (no yes/no token) | stub LLM returns "I cannot determine" | `createLlmGrader` throws `GraderError` → caller fail-soft → confidence unset |
| Grader LLM | caller aborts mid-self-check | `AbortSignal` aborted during `gradeGroundedness` | abort propagates from `gradeGroundedness` → `generate()`; call rejects (not swallowed as a grade) |
| Generation LLM (regen) | regen `generate()` throws | stub LLM throws on the 2nd call | fail-soft: keep the first (ungrounded) answer, confidence `low`-or-unset; no crash |

## Final Phase: Integration Validation (MANDATORY)

> Runs after all phases. The plan is NOT done until this chain passes.

### Execution

```
pnpm -r test                                   # unit tests across core + api + sdk (incl. fail-soft scenarios)
pnpm --filter @usetheo/rag test -- --coverage  # coverage ≥ 90% on changed files
pnpm -r typecheck                              # zero type errors
pnpm -r lint                                   # zero lint warnings
pnpm --filter @usetheo/rag-sdk build           # dist still emits (SDK contract intact)
```

### Acceptance Criteria

- [ ] All test suites green (core + api + sdk)
- [ ] Coverage ≥ 90% on changed files (confidence mapping + fail-soft 100%)
- [ ] Zero type errors; zero lint warnings
- [ ] Runtime-metric proof — stub-grader confidence-mapping tests green
- [ ] Failure scenarios green — every row of `## Failure scenarios` exercised (fail-soft observed)

### If Validation Fails

1. Identify plan-caused failures vs pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blocking.
