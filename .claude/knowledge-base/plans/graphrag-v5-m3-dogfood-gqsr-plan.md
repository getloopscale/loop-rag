---
slug: graphrag-v5-m3-dogfood-gqsr
milestone_id: M3
roadmap: ROADMAP-v5.md
created_at: 2026-07-12
goal: Wire the GQSR north-star metric + a live global-sensemaking dogfood scenario, honestly recording GQSR ~0 given M2's NO-GO.
---

# Plan: GraphRAG v5 M3 — Live dogfood + GQSR instrumentation

> **Version 1.0** — Wire the north-star **GQSR (Global-Query Success Rate)** + a `cost-per-1k-chunks`
> satellite into the dogfood-run evidence, add a live `s017-global-sensemaking` scenario that exercises
> `strategy:'global'` across API/SDK/MCP, and extend the dogfood runner so it actually builds M0
> communities + M1 reports during ingest (today it does not). Honest by construction: because M2's gate
> returned NO-GO (the heuristic extractor forms no communities over the corpus), GQSR reads **~0** — M3
> ships a *working measurement of a not-yet-working capability*, so a future functioning global-sensemaking
> becomes detectable release-over-release. Faking a green global answer would be dogfood theatre (forbidden
> by `dogfood-run-golden-rule`).

## Goal

> "Enable the dogfood-run harness to emit a **GQSR** metric (accepted global answers / global queries) +
> a `cost_per_1k_chunks` satellite in every evidence file, exercised by a live `s017-global-sensemaking`
> scenario across API/SDK/MCP, measured by `evidence.test.ts` asserting the GQSR/cost fields are computed
> + serialized — and by the live run writing an evidence file whose GQSR honestly reflects M2's NO-GO
> (`gqsr` present and ~0, not faked green)."

## Context

ROADMAP-v5 M3 — the north-star wiring. M0 detected communities; M1 summarized them; M2 exposed
`strategy:'global'` but its gate returned NO-GO (the heuristic non-LLM extractor forms no communities over
the stage-1 corpus's thematic prose → global retrieves nothing). M3 closes the measurement loop: it wires
**GQSR** (the metric that will detect when global-sensemaking starts working, e.g. after LLM extraction —
the M2 reopen trigger) + a `cost-per-1k-chunks` satellite, and adds a live dogfood scenario. The dogfood
harness today does NOT build communities/reports during ingest (`runner.ts` sets only `graphExtraction`),
so M3 must extend it — otherwise the scenario cannot even attempt a global answer. Grounded in the M3
blueprint (`knowledge-base/discoveries/blueprints/graphrag-v5-m3-dogfood-gqsr-blueprint.md`).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/dogfood/runner.ts` | ~500 | `e0ff65f` (2026-07-12) | Dogfood harness orchestrator (glob scenarios, meter, evidence) | WARN-only (always exit 0); existing scenario discovery unchanged; add community wiring + GQSR/cost payload |
| `packages/api/dogfood/_helpers/evidence.ts` | ~120 | `e0ff65f` (2026-07-12) | `EvidencePayload` + `buildFrontmatter` | 5 required frontmatter fields unchanged; add GQSR/cost extension keys (judge ignores unknown) |
| `packages/api/dogfood/_helpers/gqsr.ts` (NEW) | 0 | — | (NEW) — pure GQSR + cost-per-1k-chunks math | — |
| `packages/api/dogfood/_helpers/gqsr.test.ts` (NEW) | 0 | — | (NEW unit) | — |
| `packages/api/dogfood/scenarios/s017-global-sensemaking/scenario.ts` (NEW) | 0 | — | (NEW) — the live global-sensemaking scenario | — |
| `packages/api/dogfood/scenarios/s017-global-sensemaking/expected.md` (NEW) | 0 | — | (NEW) — scenario expectation doc | — |
| `packages/api/dogfood/_helpers/evidence.test.ts` | ~— | `e0ff65f` | Evidence serialization unit tests | extend to assert GQSR/cost fields |
| `CHANGELOG.md` | — | — | Public contract (Rule 6) | Append under `[Unreleased]` |

### Current callers / dependents

- **Symbol:** `EvidencePayload` in `packages/api/dogfood/_helpers/evidence.ts:37`
  - **Callers (production):** `packages/api/dogfood/runner.ts` (assembles + writes it); `_helpers/evidence.test.ts`.
  - **External:** the `/dogfood` judge reads the frontmatter (ignores unknown keys) — additive keys are back-compat.
- **Symbol:** `buildDefaultStageExecutor` deps in `packages/api/dogfood/runner.ts` (~255-262)
  - **Callers (production):** the runner's ingest path.
  - **External:** no. The community/report deps mirror `worker.ts:748-773`.
- **Symbol:** the scenario contract `default(ctx: ScenarioContext)` (`_helpers/scenario-context.ts`)
  - **Callers (production):** the runner glob-imports every `s*/scenario.ts`.

### Domain glossary

- **GQSR (Global-Query Success Rate)** — accepted-global-answers / global-queries; the v5 north-star.
- **accepted (global answer)** — a non-empty answer PROVABLY from `strategy:'global'` (community reports populated for the collection AND answer non-empty AND not a vector fallback). Reads rejected today (M2 NO-GO).
- **cost-per-1k-chunks** — `openai_cost_usd / (chunks_ingested / 1000)`; the north-star satellite guardrail.
- **dogfood scenario** — a `s*/scenario.ts` exporting `default(ctx)` the runner glob-discovers + runs.
- **WARN-only** — the dogfood-run invariant: a low GQSR / any non-PASS verdict is recorded, never a hard gate (always exit 0).

### Architecture boundaries affected

- **dogfood harness (test/ops)** — `_helpers/gqsr.ts` is pure math (no I/O); `runner.ts` orchestrates (composition root of the harness); the scenario hits the running server via HTTP/SDK/MCP.
- No production `src/` code changes — M3 is entirely in the `dogfood/` harness + evidence. The community/report BUILD in the harness mirrors the worker's flags (reuses M0/M1 stages).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/graphrag-v5-m3-dogfood-gqsr-blueprint.md` — the M3 harness map + honest NO-GO framing + 5 ADRs. Cited throughout.
- **Internal (M2):** `knowledge-base/reviews/graphrag-v5-m2-strategy-global-review-2026-07-12.md` + the gate audit — why GQSR reads ~0.
- **Reference (template scenario):** `packages/api/dogfood/scenarios/s016-answers-strategy/scenario.ts` — the API/SDK/MCP answer scenario s017 mirrors (`strategy:'graph'` → `'global'`).
- **Reference (worker community wiring):** `packages/api/src/worker.ts` (the `graphCommunities`/`graphCommunityReports` deps the runner must replicate).
- **Rules:** `.claude/rules/cycle-dogfood-run.md` + `.claude/rules/dogfood-run-golden-rule.md` (WARN-only + frontmatter contract).

## Objective

- [ ] The dogfood runner builds M0 communities + M1 reports during ingest (real LLM+embedder injected).
- [ ] A pure `computeGqsr` + `costPer1kChunks` helper (net-new) with unit tests.
- [ ] `EvidencePayload` + `buildFrontmatter` carry `gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested`.
- [ ] A live `s017-global-sensemaking` scenario exercises `strategy:'global'` across API/SDK/MCP + reports whether the answer was global-accepted.
- [ ] The live run writes an evidence file with an honest GQSR (~0 given M2 NO-GO, NOT faked green). Full gate chain green; `/review` = READY_TO_MERGE.

## ADRs

### D1 — Extend the dogfood runner to build communities + reports

- **Decision:** the runner injects `graphCommunities: true` + `graphCommunityReports: true` + the community store + a real `LlmProvider` + embedder into `buildDefaultStageExecutor`, so harness ingest runs M0 detection + M1 reports (mirroring `worker.ts:748-773`).
- **Rationale:** today `runner.ts` sets only `graphExtraction:true` → `graph_communities` is empty → global fail-closes to vector 100% → the scenario cannot even attempt a global answer. The measurement is meaningless without the data.
- **Alternatives considered:** set env flags only — rejected (the runner constructs the executor directly, not via the worker's env path); leave communities off + assert fallback — rejected (then GQSR can never move even when the capability works).
- **Consequences:** the harness ingest now costs M1 LLM report calls (metered); the scenario can attempt a real global answer (which honestly still fails on this corpus per M2).

### D2 — Define GQSR + "accepted" honestly

- **Decision:** GQSR = accepted / global-queries. The scenario DECLARES its query as global (it authored the aggregative question — no runtime NL classifier). "Accepted" = answer non-empty AND `graph_communities` populated for the collection AND the answer is provably not a vector fallback (a sub-case checks the global path was exercised).
- **Rationale:** the north-star must measure GLOBAL success, not any answer. A vector fallback is non-empty but not a global answer — accepting it would be dogfood theatre (blueprint ADR-M3-2).
- **Alternatives considered:** accept any non-empty answer — rejected (theatre); a runtime NL classifier — rejected (YAGNI; the scenario knows its own query is global).
- **Consequences:** GQSR reads ~0 today (honest) and will move only when global-sensemaking actually works.

### D3 — cost-per-1k-chunks satellite

- **Decision:** capture `chunks_ingested`, compute `openai_cost_usd / (chunks_ingested / 1000)`, add both to the evidence payload + frontmatter.
- **Rationale:** the north-star satellite is a per-scale-normalized cost (flat-or-falling while GQSR rises), not total cost.
- **Alternatives considered:** total cost only (existing) — rejected (not scale-normalized); cost-per-doc — rejected (chunks are the ingest unit the roadmap named).
- **Consequences:** a zero-chunk run yields `cost_per_1k_chunks: null` (guard divide-by-zero).

### D4 — Additive evidence extension keys (back-compat)

- **Decision:** GQSR/cost keys are NEW extension fields; the 5 required frontmatter fields are untouched.
- **Rationale:** the `/dogfood` judge ignores unknown keys (evidence.ts) → additive keys are non-breaking.
- **Alternatives considered:** change the required-field set — rejected (breaks the judge contract).
- **Consequences:** existing evidence consumers unaffected.

### D5 — WARN-only preserved

- **Decision:** a low/zero GQSR is recorded in evidence, NEVER a hard gate; the runner always exits 0.
- **Rationale:** the dogfood-run golden-rule WARN-only invariant is LOCKED; a ~0 GQSR is the honest measurement, not a failure.
- **Alternatives considered:** fail the run on GQSR < threshold — rejected (violates the locked WARN-only invariant + would block on a known-NO-GO capability).
- **Consequences:** the dogfood run stays green (WARN); the GQSR signal lives in the evidence for `/dogfood` + `/review` to read.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| GQSR reads ~0 today (M2 NO-GO) — could look like a broken deliverable | Medium | documented honestly (the MEASUREMENT is the deliverable; the roadmap presupposes GQSR may read low → prescribes M4) | core |
| Harness now runs M1 LLM reports → real OpenAI cost per dogfood run | Low | metered (cost-per-1k-chunks captured); scenario corpus is small; only when the community flags are on | core |
| `meteringLlmProvider` under-reports streamed completion tokens | Low | verify M1 report generation uses `generate` (not `generateStream`) — it does (`community-reports-stage` calls `generate`) | core |
| A future GO makes "accepted" logic wrong if it over-credits | Low | "accepted" requires the global path proven (communities populated + non-fallback), not just non-empty | core |

## Unresolved Questions

- Q1 — Should GQSR aggregate across multiple global scenarios or one? Resolved: M3 ships ONE `s017` global scenario; GQSR is computed over its global sub-cases; more scenarios extend the denominator later. (documented in D2.)
- Q2 — How is "not a vector fallback" detected? Resolved: the scenario asserts `graph_communities` populated for the collection (via a direct PG check, mirroring s016) AND the answer non-empty; if communities are empty the query is counted global-but-rejected. (documented in D2.)
- Q3 — Does the harness LLM cost need a cap? Resolved: no hard cap in M3 (the corpus is tiny); the cost-per-1k-chunks satellite is the observability. (resolved at plan time.)

## Dependency Graph

```
Phase 0 (runner builds communities+reports) ──▶ Phase 2 (s017 scenario)
Phase 1 (GQSR + cost helper + evidence fields) ──▶ Phase 2
                    │                                  │
                    ▼                                  ▼
                 (both feed) ───────────────▶ Final Phase (live run → honest evidence)
```

---

## Phase 0: Runner builds communities + reports

**Objective:** Harness ingest runs M0 detection + M1 reports (mirroring the worker).

### T0.1 — Inject community + report stages into the dogfood runner

#### Objective
Extend the runner's `buildDefaultStageExecutor` deps with `graphCommunities: true`, `graphCommunityReports: true`, `communityStore`, a real `LlmProvider`, and the report embedder — so `graph_communities` + reports are built during harness ingest.

#### Why this step (action + reasoning)
1. **What this step does** — replicate `worker.ts:748-773`'s community+report wiring in the dogfood runner's executor construction.
2. **Why it is necessary now** — without it `graph_communities` is empty in the harness → the s017 scenario can never attempt a global answer (blueprint ADR-M3-1, gap #1).

#### Evidence
`packages/api/dogfood/runner.ts` (~255-262, the `graphExtraction:true`-only wiring), `packages/api/src/worker.ts` (the community/report deps to mirror), blueprint § "Honest gap".

#### Files to edit
```
packages/api/dogfood/runner.ts — inject graphCommunities/graphCommunityReports/communityStore/llmProvider/reportEmbedder
```

#### Deep file dependency analysis
- `runner.ts` — construct `createCommunityStore(pool)` + the real `LlmProvider` (from the metered provider already in the runner) + the metered embedder; pass them + the flags to `buildDefaultStageExecutor`. Downstream: the s017 scenario's global answer path.

#### Deep Dives
- **Wiring:** mirror `worker.ts` exactly — `{ graphExtraction:true, graphStore, extractor, graphCommunities:true, communityStore, graphCommunityReports:true, llmProvider: meteredLlm, reportEmbedder: meteredEmbedder }`. Reuse the runner's already-metered LLM + embedder so report cost flows through the ledger.
- **Invariants:** the runner still WARN-only; a report-generation failure is best-effort (never aborts ingest).
- **Edge cases:** a sparse graph → zero communities → zero reports (honest — the M2 corpus reality).

#### TDD
```
RED:     runner_wires_community_and_report_stages() — assert buildDefaultStageExecutor receives graphCommunities+graphCommunityReports+communityStore (unit, via a spy/inspection of the deps)
GREEN:   inject the deps
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- runner
```

#### Concurrency tests

(none — single-threaded) — the runner constructs the executor once at startup; no shared mutable state added.

#### Acceptance Criteria
- [ ] `runner_wires_community_and_report_stages()` passes (the executor receives the community+report deps).
- [ ] `pnpm --filter @usetheo/rag-api typecheck` green.
- [ ] Pass: `pnpm --filter @usetheo/rag-api lint` no new warnings on `runner.ts`.

#### DoD
- [ ] Runner builds communities+reports; unit green.

---

## Phase 1: GQSR + cost helper + evidence fields

**Objective:** Pure GQSR/cost math + additive evidence keys.

### T1.1 — `gqsr.ts` pure helper + `EvidencePayload`/frontmatter extension

#### Objective
`computeGqsr(globalQueries, accepted): { gqsr, gqsr_global_queries, gqsr_accepted }` and `costPer1kChunks(costUsd, chunksIngested): number | null`; add the fields to `EvidencePayload` + `buildFrontmatter`; the runner populates them.

#### Why this step (action + reasoning)
1. **What this step does** — a pure math helper (unit-testable, no I/O) + additive evidence serialization for the north-star + satellite.
2. **Why it is necessary now** — the metric is M3's deliverable; separating the math (pure) from the runner (I/O) keeps it testable (SRP). Cited: `evidence.ts:37-51,87-116`.

#### Evidence
`packages/api/dogfood/_helpers/evidence.ts:37-51` (`EvidencePayload`), `:87-116` (`buildFrontmatter`), `pricing.ts:24` (`costUsd`), blueprint § "Coverage Corner 3".

#### Files to edit
```
packages/api/dogfood/_helpers/gqsr.ts (NEW) — computeGqsr + costPer1kChunks (pure)
packages/api/dogfood/_helpers/gqsr.test.ts (NEW) — unit
packages/api/dogfood/_helpers/evidence.ts — add gqsr/gqsr_*/cost_per_1k_chunks/chunks_ingested to payload + frontmatter
packages/api/dogfood/_helpers/evidence.test.ts — assert the new fields serialize
packages/api/dogfood/runner.ts — compute + populate the new payload fields
```

#### Deep file dependency analysis
- `gqsr.ts` (NEW) — pure; takes counts, returns the metric. Downstream: the runner.
- `evidence.ts` — add optional fields (`gqsr?`, `cost_per_1k_chunks?`, `chunks_ingested?`) — additive, back-compat.

#### Deep Dives
- **Signatures:** `computeGqsr(globalQueries: number, accepted: number): { gqsr: number; gqsr_global_queries: number; gqsr_accepted: number }` — `gqsr = globalQueries === 0 ? 0 : accepted / globalQueries`. `costPer1kChunks(costUsd: number, chunksIngested: number): number | null` — `chunksIngested === 0 ? null : costUsd / (chunksIngested / 1000)`.
- **Invariants:** GQSR ∈ [0,1]; divide-by-zero → 0 / null.
- **Edge cases:** zero global queries → gqsr 0; zero chunks → cost null.

#### Pseudo-code / Signatures
```pseudocode
computeGqsr(globalQueries, accepted):
  return { gqsr: globalQueries === 0 ? 0 : accepted / globalQueries,
           gqsr_global_queries: globalQueries, gqsr_accepted: accepted }
costPer1kChunks(costUsd, chunks):
  return chunks === 0 ? null : costUsd / (chunks / 1000)
```

#### TDD
```
RED:     compute_gqsr_is_accepted_over_global_queries() — (2 global, 1 accepted) → 0.5
RED:     compute_gqsr_zero_global_queries_is_zero() — (0,0) → 0 (no divide-by-zero)
RED:     cost_per_1k_chunks_computes_and_guards_zero() — (0.05, 500) → 0.10 ; (x, 0) → null
RED:     evidence_serializes_gqsr_and_cost_fields() — buildFrontmatter includes the keys
GREEN:   implement gqsr.ts + extend evidence.ts + runner populate
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- gqsr evidence
```

#### Concurrency tests

(none — single-threaded) — pure math + serialization; no shared state.

#### Acceptance Criteria
- [ ] `gqsr.test.ts` passes 3/3 via `pnpm --filter @usetheo/rag-api test -- gqsr` (accepted/total, zero-guard, cost + null-guard).
- [ ] `evidence.test.ts` asserts `gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested` serialize into the frontmatter.
- [ ] Pass: `test:coverage` 100% on `gqsr.ts`; `lint` 0 warnings; `wc -l` ≤ 500.

#### DoD
- [ ] GQSR/cost math + evidence fields wired; unit green.

---

## Phase 2: The s017-global-sensemaking scenario

**Objective:** A live scenario exercising `strategy:'global'` across API/SDK/MCP + reporting global-accept.

### T2.1 — `s017-global-sensemaking/scenario.ts` (mirrors s016)

#### Objective
Seed a corpus, ask an aggregative global question via `strategy:'global'` on HTTP `/v1/answers` + SDK + MCP, assert a non-empty answer, and record whether the answer was global-accepted (communities populated for the collection). Feed the global-query + accepted counts to the runner's GQSR.

#### Why this step (action + reasoning)
1. **What this step does** — the live surface that produces the GQSR signal, mirroring s016's 3-surface answer shape with `strategy:'global'` + a direct-PG community-population check.
2. **Why it is necessary now** — GQSR needs a real global query executed against the live server; s016 is the proven template. Cited: `s016-answers-strategy/scenario.ts:33-90`.

#### Evidence
`packages/api/dogfood/scenarios/s016-answers-strategy/scenario.ts:33-90` (the template), `_helpers/{seed-doc,dogfood-assert,scenario-context}.ts`, blueprint § "Coverage Corner 4".

#### Files to edit
```
packages/api/dogfood/scenarios/s017-global-sensemaking/scenario.ts (NEW) — the scenario
packages/api/dogfood/scenarios/s017-global-sensemaking/expected.md (NEW) — expectation doc
```

#### Deep file dependency analysis
- `scenario.ts` (NEW) — `default(ctx)` copies s016: `seedReadyDoc`, then HTTP/SDK/MCP answers with `strategy:'global'`; adds a direct-PG check that `graph_communities` is populated for the collection (the "accepted-as-global" signal). Returns a `ScenarioResult` whose sub-cases include the global-query outcome the runner reads for GQSR.

#### Deep Dives
- **Global query:** an aggregative question ("what are the overarching themes across these documents?").
- **Accept signal (D2):** accepted iff answer non-empty AND `SELECT count(*) FROM graph_communities WHERE collection_id = $1` > 0 (the global path had data). Empty communities → global-but-rejected (honest, given M2 NO-GO).
- **Surfaces:** HTTP + SDK + MCP each attempt the global answer (mirror s016:67-87).
- **Invariants:** a throwing scenario → `outcome:'fail'` (never escapes the runner); WARN-only.
- **Edge cases:** MCP/SDK strategy param must be accepted (M2 wired it).

#### TDD
```
RED:     (scenario is exercised by the live run — its assertions ARE the test; a unit smoke asserts the module imports + exports default)
GREEN:   author scenario.ts + expected.md
REFACTOR: None expected
VERIFY:  the Final Phase live run exercises it (THEORAG_PG_URI + OPENAI_API_KEY)
```

#### Concurrency tests

(none — single-threaded) — the scenario runs sequentially in the runner; no shared mutable state.

#### Acceptance Criteria
- [ ] `s017-global-sensemaking/scenario.ts` exports `default(ctx)` and is glob-discovered by the runner (auto, no manifest).
- [ ] The scenario attempts `strategy:'global'` on HTTP + SDK + MCP (3 sub-cases) + the community-population accept check.
- [ ] Pass: `pnpm --filter @usetheo/rag-api typecheck` + `lint` on the scenario.

#### DoD
- [ ] Scenario authored + discovered; typecheck/lint green.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v5 M3 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A dogfood scenario exercises a global query via API/SDK/MCP + records the outcome | T2.1 | s017 scenario, 3 surfaces + accept check |
| 2 | GQSR computed from real runs + emitted as a metric | T1.1, T2.1 | `computeGqsr` + evidence fields + scenario feeds counts |
| 3 | cost-per-1k-chunks satellite emitted alongside | T1.1 | `costPer1kChunks` + evidence field |
| 4 | Evidence file per the dogfood-run golden rule (frontmatter compliant) | T1.1 | additive extension keys; 5 required fields untouched |
| 5 | The harness actually builds communities+reports (else GQSR can never move) | T0.1 | runner community/report wiring |
| 6 | Honest GQSR (~0 today, not faked green) | T2.1, Final Phase | accept requires the global path proven; live run records ~0 |

**Coverage: 6/6 functional requirements covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag-api test` green.
- [ ] Zero type errors — `pnpm --filter @usetheo/rag-api typecheck`.
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint` on changed files.
- [ ] File-size budget respected (every changed file ≤ 500 lines).
- [ ] CHANGELOG.md updated under `[Unreleased]`.
- [ ] Backward compatibility preserved (additive evidence keys; WARN-only; existing scenarios unaffected).
- [ ] **Runtime-metric proof** — the live dogfood run writes an evidence file with `gqsr` + `cost_per_1k_chunks` present (GQSR ~0, honest).
- [ ] **Plan archived** after `/review` = READY_TO_MERGE AND PR merged.

## Failure scenarios (external I/O — Postgres + OpenAI + HTTP server)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `OPENAI_API_KEY` absent | no key for M1 reports / query embed | run without the key | runner emits `DOGFOOD_BLOCKED` (precondition), WARN-only exit 0 (per golden rule) |
| `postgres` (community-population check) | DB error during the accept check | broken pool | the scenario sub-case fails (→ `outcome:'partial'/'fail'`), never crashes the runner |
| HTTP `/v1/answers` (global) | global returns a vector fallback (M2 NO-GO) | the live corpus (thematic prose, no communities) | answer non-empty but NOT global-accepted → GQSR counts it rejected (honest) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Prove the full M3 chain + produce an honest GQSR evidence file.

### Execution
1. `pnpm --filter @usetheo/rag-api typecheck && lint` — green.
2. `pnpm --filter @usetheo/rag-api test` — unit green (gqsr, evidence, runner wiring).
3. `THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` (with `DOGFOOD_WRITE_EVIDENCE`) — the live run exercises s017 + writes evidence.
4. Read the evidence file — assert `gqsr` + `cost_per_1k_chunks` present; GQSR honestly ~0 (M2 NO-GO), not faked green.
5. `/code-quality` PASS on the new modules.

### Done when
- All green AND the evidence file carries an honest GQSR + cost-per-1k-chunks AND `/review` = READY_TO_MERGE.
