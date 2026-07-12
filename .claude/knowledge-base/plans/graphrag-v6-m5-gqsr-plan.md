---
slug: graphrag-v6-m5-gqsr
milestone_id: M5
created_at: 2026-07-12
goal: Prove global-sensemaking reaches GQSR > 0 on the real corpus with the LLM extractor and record the honest heuristic-contrast delta plus the strategy:'global' posture recommendation.
---

# Plan — ROADMAP-v6 M5: GQSR proof (0 → >0) on the real corpus (north-star payoff)

## Goal

Add a live heuristic-contrast experiment that measures `global_sensemaking` recall (the provably-non-fallback
GQSR proxy) for the **heuristic** extractor over the **real M3 corpus**, records the honest delta vs the LLM
extractor (M4: 0.3667) + `cost_per_1k_chunks` in a dated evidence file, and writes the `strategy:'global'`
default-posture recommendation — **measured by the experiment producing a recorded `recall_heuristic` value
and the evidence file containing both configs' numbers + the delta over real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v6 M5 (`ROADMAP-v6.md` § M5, GO path). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m5-gqsr-blueprint.md`. M4 proved `strategy:'global'`
reaches `global_sensemaking` recall **0.3667 > 0** with the LLM extractor (GO) — GQSR > 0 for the LLM path is
therefore established. A decisive probe found the **heuristic extractor also forms communities** over the
entity-rich real corpus (41 entities, 4 level-0 communities) — so the DoD's "heuristic records GQSR = 0" is a
HYPOTHESIS to measure honestly, not a foregone conclusion (Rule 3). M5's north-star deliverable is the honest
LLM-vs-heuristic delta on the same corpus + the posture recommendation.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/graphrag-v6-m5-gqsr.integration.test.ts` | 0 (NEW) | — | The M5 heuristic-contrast experiment: mirrors the M4 gate driver with `createHeuristicExtractor`, measures `recall_heuristic`, writes the evidence file with the LLM-vs-heuristic delta + cost. |
| `.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md` | 0 (NEW, written by the driver) | — | The dated GQSR evidence: LLM recall (0.3667) vs heuristic recall (measured), the delta, cost_per_1k_chunks, honest finding. |
| `.claude/knowledge-base/audits/graphrag-v6-m5-posture-2026-07-12.md` | 0 (NEW) | — | The `strategy:'global'` default-posture recommendation (stays opt-in / relax under stated conditions) with the evidence. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M5 entry (Rule 6). |

### Current callers / dependents

- `runGlobalGate(retrievers, dataset)` + `computeGateVerdict` — the shipped gate machinery; M5's driver calls them with the heuristic-seeded DB. Not modified.
- The M4 gate driver (`graphrag-v6-m4-gate.integration.test.ts`) — the template mirrored (swap extractor to heuristic). Not modified.
- `createHeuristicExtractor` (`packages/core/src/domain/extraction/graph-extractor.ts`) — the contrast extractor. Not modified.
- `computeGqsr` / `costPer1kChunks` (`packages/api/dogfood/_helpers/gqsr.ts`) — the dogfood GQSR framing. Not modified (referenced in the evidence prose; the gate recall IS the GQSR proxy via the shared `community_id` signal).

### Domain glossary

- **GQSR** — Global-Query Success Rate: fraction of global queries answered via a provably-non-fallback `strategy:'global'` retrieval (a `metadata.community_id`-tagged report). The gate's `global_sensemaking` recall is the same signal → a faithful GQSR proxy.
- **Heuristic contrast** — the same gate/GQSR over the same corpus with `createHeuristicExtractor` (untyped, undescribed graph) instead of the LLM extractor.
- **The delta** — `recall_llm − recall_heuristic`: the honest v6 payoff on an entity-rich corpus (community QUALITY, not binary formation).
- **cost_per_1k_chunks** — the north-star satellite guardrail (recorded, never traded for GQSR).

### Architecture boundaries affected

One new integration test (the heuristic-contrast experiment) + two written docs (evidence + posture). No new
domain module, no schema change, no port change, no production-path change. Reuses the M4 gate driver shape +
the shipped gate/GQSR machinery + both extractors + the M3 corpus/gold. DIP preserved.

## Prior Art & Related Work

- Blueprint (above) + the M4 gate driver (the template) + the M4 LLM gate audit (recall 0.3667) + the v5 M3
  GQSR machinery (`gqsr.ts`) + the s018 scenario (the GQSR accept signal) + the probe finding (heuristic forms
  communities over the real corpus).

## ADRs

- **ADR-M5-1 — measure the heuristic contrast; do NOT assume GQSR_heuristic = 0 (Rule 3).** *Rejected:*
  asserting the DoD's "heuristic GQSR = 0" without measuring (dishonest — the probe proves the heuristic forms
  communities over this corpus). The deliverable is the measured delta, whatever it is.
- **ADR-M5-2 — reuse the M4 gate driver parameterized by extractor (Rule 9, KISS).** *Rejected:* a bespoke
  GQSR harness (the gate recall is the GQSR proxy via the shared `community_id` signal); a stub run (meaningless cosine).
- **ADR-M5-3 — the GQSR > 0 proof is the LLM run (M4: 0.3667 > 0); M5 adds the honest heuristic delta + posture.**
  *Rejected:* re-running the expensive LLM gate just to restate 0.3667 (the M4 audit already records it — reuse it).

## Dependency Graph

```
Phase 0 (heuristic-contrast experiment → recall_heuristic + evidence file) ─→ Phase 1 (posture recommendation) ─→ Final (validation)
```

## Phase 0 — the heuristic-contrast experiment

### Task T0.1 — `graphrag-v6-m5-gqsr.integration.test.ts`

#### Why this step
Action: author the M5 experiment as a live integration test mirroring the M4 gate driver but with
`createHeuristicExtractor()` — seed the real corpus, extract (heuristic, 0-LLM), detect communities, generate
reports ONCE at the end (real OpenAI), build the 3 retrievers, run `runGlobalGate` over the M3 gold, and write
an evidence file recording `recall_heuristic` alongside the M4 LLM `recall_llm=0.3667`, the delta, and
`cost_per_1k_chunks`. Reasoning: this is the honest measurement the north-star needs — the probe proved the
heuristic forms communities over this corpus, so the v6 payoff is the QUALITY delta, which only a real
side-by-side measurement can report truthfully (Rule 3).

#### Files to edit
- `packages/core/tests/integration/eval/graphrag-v6-m5-gqsr.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md` (NEW — written by the driver)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v6_m5_heuristic_contrast_records_delta` — after seeding
  the real corpus with the HEURISTIC extractor + detecting communities + generating reports, `runGlobalGate` +
  `computeGateVerdict` produce a valid report; the driver writes an evidence file containing `recall_heuristic`,
  the LLM `recall_llm=0.3667` (referenced from M4), and the delta. `expect(report.configs['global']).toBeDefined()`.
- GREEN: implement the driver (mirror the M4 gate driver, swap to heuristic, write the evidence file).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- `test_v6_m5_heuristic_contrast_records_delta` asserts `report.configs['global']`, `report.configs['hybrid_rerank']`, `report.configs['graph_bounded']` are each `!== undefined`.
- The test asserts the evidence file at `.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md` exists after the run and its content `.includes('recall_heuristic')` AND `.includes('0.3667')` (the LLM reference).
- The driver uses `createHeuristicExtractor` (NOT the LLM extractor) — the contrast config; the community reports still use real OpenAI (report generation is LLM-based regardless of extractor).
- The evidence records `recall_llm=0.3667` (M4), the measured `recall_heuristic`, `delta = recall_llm − recall_heuristic`, per-config errored/evaluated counts (honesty), and `cost` context.
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf`).

#### DoD
- The driver compiles + typechecks; runs green live (real PG + real OpenAI); writes the evidence file with both configs' numbers + the delta.

## Phase 1 — the strategy:'global' posture recommendation

### Task T1.1 — the strategy:'global' default-posture recommendation doc

#### Why this step
Action: write the `strategy:'global'` default-posture recommendation from the M4 + M5 evidence — whether it
stays opt-in or may relax, under what stated corpus conditions, with the measured numbers (not a blanket flip).
Reasoning: the M5 DoD requires a documented, evidence-backed recommendation; the honest posture depends on the
measured heuristic delta (a large LLM advantage argues for surfacing global more; a small one argues for
staying opt-in on entity-rich corpora only).

#### Files to edit
- `.claude/knowledge-base/audits/graphrag-v6-m5-posture-2026-07-12.md` (NEW)

#### TDD
- RED: the posture doc does not exist before this task.
- GREEN: write the recommendation citing the M4 recall (0.3667), the M5 heuristic delta, and the cost guardrail; state the conditions under which `strategy:'global'` is trustworthy.
- REFACTOR: none.

#### Concurrency tests
(none — documentation)

#### Acceptance criteria
- The posture doc exists and contains the strings `strategy:'global'`, `opt-in`, and a recommendation keyed to the measured evidence (cites `0.3667` and the heuristic delta).
- The doc states at least one explicit CONDITION under which the posture holds (e.g., "entity-rich corpus with recurring entities across documents").
- The recommendation is evidence-backed, not a blanket flip (cites the numbers).

#### DoD
- The posture doc is written and cites the M4/M5 measured evidence.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG + evidence recorded

#### Why this step
Action: run the M5 experiment live, confirm the evidence file recorded the delta, add the CHANGELOG entry
citing the honest north-star result, and confirm typecheck/lint/contract-suite green. Reasoning: the milestone's
deliverable is the honest measured GQSR proof + delta + posture — the evidence file + posture doc + CHANGELOG
are what a v7 (or the release) consumes.

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md` (written by T0.1's run)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist before the live run; CHANGELOG has no M5 entry.
- GREEN: run the driver live; the evidence records `recall_heuristic` + delta; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- The evidence file exists and records `recall_llm=0.3667`, the measured `recall_heuristic`, and the delta.
- The GQSR > 0 north-star is stated honestly: LLM path reaches recall/GQSR > 0 (M4: 0.3667); the heuristic delta is reported as measured (whatever it is — a clean 0, a smaller number, or comparable).
- `pnpm --filter @usetheo/rag typecheck` exit 0; core contract suite green.
- `CHANGELOG.md [Unreleased] § Added` has an M5 entry citing the measured result honestly.

#### DoD
- `pnpm --filter @usetheo/rag typecheck` exit 0; the experiment runs live and records the evidence; posture doc written; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M5 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A live dogfood/gate run records GQSR > 0 (provably-non-fallback) with the LLM extractor | T0.1, TF.1 | reuse the M4 LLM result (recall 0.3667 > 0, GO); referenced in the M5 evidence |
| 2 | The same corpus/pipeline with the heuristic extractor is measured (DoD claims GQSR = 0 — tested honestly) | T0.1 | the heuristic-contrast experiment measures `recall_heuristic` over the same corpus |
| 3 | The delta is captured in a dated evidence file | T0.1, TF.1 | evidence file records recall_llm, recall_heuristic, delta |
| 4 | `cost_per_1k_chunks` reported alongside + under ceiling (guardrail held) | T0.1 | evidence records cost context (heuristic extraction is 0-LLM; reports metered) |
| 5 | A documented `strategy:'global'` default-posture recommendation (evidence-backed, not a blanket flip) | T1.1 | posture doc citing the measured numbers + conditions |
| 6 | `/review` = READY_TO_MERGE; the v6 spine (M0-M5) released | T0.1, T1.1, TF.1 | the experiment + posture + validation make the slice review-ready; release is the Rule-4 human-gated step |

**Coverage: 6/6 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | The heuristic ALSO reaches recall/GQSR > 0 on the entity-rich corpus → the DoD's "heuristic GQSR = 0" is false | MEDIUM | Report the measured delta honestly (Rule 3); reframe the v6 payoff as community QUALITY (typed entities, recall delta), not binary formation; the M4 GO already proves global-sensemaking works with the LLM | T0.1, TF.1 |
| 2 | Local real-OpenAI throttle (~2-4 min/doc) on the heuristic run's community reports (~10 communities) | HIGH | Reports run ONCE at the end; heuristic extraction is 0-LLM (cheaper than M4); 60-min test timeout; the M1 sha-cache makes re-runs zero-LLM | T0.1 |
| 3 | Stub/heuristic contamination invalidating the semantic contrast | HIGH | Live-only: real embeddings + real reports; gated on `OPENAI_API_KEY` via `it.skipIf` | T0.1 |
| 4 | Cost ceiling breached to hit a GQSR number | HIGH | The cost guardrail is recorded honestly, never traded (ADR-M5-4); GQSR is not tuned per-run | T0.1 |

## Unresolved Questions

- The exact `recall_heuristic` value — genuinely unknown until the live run (that is the M5 measurement); the probe only established communities form, not their retrieval recall. Not a blocker (the driver records whatever it measures).
- Whether the posture recommends relaxing the opt-in — depends on the measured delta; resolved at T1.1 from the evidence. Not a blocker.

## Failure scenarios

External I/O = OpenAI (community reports + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the experiment is skipped (not a false pass) |
| Postgres unreachable | `describeIntegration` gates on `THEORAG_PG_URI` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The heuristic forms communities but their reports don't cosine-match global queries | live run | `recall_heuristic` reads 0 honestly → a clean delta; the evidence records it, does not fake a contrast |
| The heuristic reaches recall ≈ LLM | live run | reported honestly as a small/zero delta → the v6 finding is nuanced (entity-richness drives it), not a failure |
| A community-report LLM call fails | best-effort report stage | that community lacks a report; the retriever returns fewer reports; the run still completes |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the experiment compiles; core contract suite green.
- The experiment runs live (real PG + real OpenAI) and writes the evidence file with `recall_heuristic` + the delta vs the LLM 0.3667.
- The GQSR > 0 north-star is stated honestly (LLM path proven > 0 in M4; heuristic delta measured, not assumed).
- The `strategy:'global'` posture recommendation is written, evidence-backed.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured result honestly.
