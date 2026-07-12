---
slug: graphrag-v6-m4-gate
milestone_id: M4
created_at: 2026-07-12
goal: Run the live multi-config global-sensemaking gate with the LLM extractor over the real M3 corpus and emit an honest GO/NO-GO verdict audit.
---

# Plan — ROADMAP-v6 M4: reopen the global-sensemaking gate (GO/NO-GO) with the LLM extractor

## Goal

Add a live gate driver that ingests the real M3 corpus with the LLM extractor (M0–M2), runs the existing
`runGlobalGate` + `computeGateVerdict` over the `graphrag-v6-real.json` cases, and writes an honest GO/NO-GO
audit — **measured by the driver producing a valid `verdict ∈ {GO, NO-GO}` recorded at
`.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md` over real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v6 M4 (`ROADMAP-v6.md` § M4). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m4-gate-blueprint.md`: the multi-config gate
mechanism (`runGlobalGate`, `computeGateVerdict`) is shipped from v5 M2/M3; M4 mirrors the v5 M2 live gate
driver (`packages/core/tests/integration/eval/graphrag-global-gate.integration.test.ts`), swapping the
**extractor** (heuristic → LLM, M0–M2) and the **corpus + dataset** (synthetic stage-1 → real M3). Reopens
the v5 M2 NO-GO (`.claude/knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt`), whose documented
reopen trigger was exactly "an LLM-based extractor OR an entity-rich corpus". NO-GO stays a valid honest
completion (Rule 3); proving GQSR 0→>0 is M5.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts` | 0 (NEW) | — | The M4 live gate driver: seed real corpus → LLM extract → detect → reports → 3 retrievers → `runGlobalGate` → `computeGateVerdict` → audit. Mirrors the v5 M2 driver. |
| `.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md` | 0 (NEW, written by the driver) | — | The GO/NO-GO verdict audit with the real numbers + config + diagnosis. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M4 entry (Rule 6). |

### Current callers / dependents

- `runGlobalGate(retrievers, dataset)` (`packages/core/eval/run-graphrag-global-gate.ts:39`) — accepts a
  dataset override; the M4 driver calls it with the `graphrag-v6-real.json` cases. Not modified.
- `computeGateVerdict(report, dateLabel)` (`packages/core/src/domain/eval/gate-verdict.ts:34`) — the GO/NO-GO
  judge. Not modified.
- The v5 M2 driver (`graphrag-global-gate.integration.test.ts:40-110`) — the template being mirrored. Not modified.
- `createLlmGraphExtractor` / `extractStage` / `communitiesStage` / `communityReportsStage` — the M0–M2 stages, called by the new driver. Not modified.
- `createGlobalRetriever` / `createHybridRetriever` / `createGraphRetriever` — the 3 gate configs. Not modified.

### Domain glossary

- **Gate** — the multi-config comparison: `strategy:'global'` vs {hybrid+rerank, graph-bounded} on the `global_sensemaking` stratum.
- **GO / NO-GO** — `computeGateVerdict`: GO iff `global` strictly beats the best baseline on `global_sensemaking` recall AND no `local_fact` regression AND `multi_hop` ≥ min baseline; else NO-GO.
- **LLM extractor** — `createLlmGraphExtractor` (M0–M2): typed entities + described edges + bounded gleaning, real OpenAI.
- **Real corpus** — `graphrag-v6-real-corpus.json` (8 entity-rich computing-history docs); `graphrag-v6-real.json` = `{ k, corpus, cases }` gold on `document_id`.
- **matchOn: 'document_id'** — gold is matched at document granularity (chunk ids are unknowable in a committed corpus).

### Architecture boundaries affected

One new integration test (the gate driver) + one audit file it writes. No new domain module, no schema
change, no port change, no production-path change. Reuses the shipped eval harness + M0–M2 stages + the 3
retrievers. DIP preserved (the driver injects the real extractor/embedder/llmProvider into pure stages).

## Prior Art & Related Work

- Blueprint (above) + the v5 M2 live gate driver (the exact template) + the v5 M2 NO-GO audit (what M4
  reopens) + the M3 substrate proof (communities form over the real corpus via unrigged Louvain). MS-GraphRAG
  (`references/graphrag`) global-sensemaking evaluation used head-to-head config comparison — the same shape.

## ADRs

- **ADR-M4-1 — mirror the v5 M2 driver, swap extractor + corpus (don't build a new gate).** *Rejected:* a
  bespoke gate runner (reinvention, Rule 9); a unit gate over stubbed retrievers (a stub embedder makes
  cosine meaningless — no honest semantic verdict). Cites `rules/parsimony-ladder.md` (rung 4: reuse) + Rule 9.
- **ADR-M4-2 — live-only: real OpenAI + real embeddings + real Postgres.** *Rejected:* a stub run (a hash
  cosine yields a meaningless verdict — the exact v5 M2 discipline). Gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **ADR-M4-3 — NO-GO is a valid evidence-backed completion (Rule 3).** *Rejected:* re-tuning the
  corpus/extractor per-run to force a GO (rigging). The driver asserts a valid verdict was computed + recorded, not that it is GO.
- **ADR-M4-4 — single-pass extraction acceptable under the local ~120s/call throttle; gleaning is the
  configurable quality knob.** *Rejected:* forcing high gleaning that times out (the verdict never lands).
  The audit records the exact config so the verdict is reproducible; the M1 sha-cache makes re-runs zero-LLM.

## Dependency Graph

```
Phase 0 (M4 gate driver — seed + LLM extract + detect + reports + gate + audit) ─→ Final (execute live + validation)
```

## Phase 0 — the M4 live gate driver

### Task T0.1 — `graphrag-v6-m4-gate.integration.test.ts`

#### Why this step
Action: author the M4 gate driver as a live integration test mirroring the v5 M2 driver — load
`graphrag-v6-real-corpus.json` (all docs), seed each doc + chunk, run `extractStage` with
`createLlmGraphExtractor({ llmProvider: createOpenAILlmProvider(...), maxGleanings })` → `communitiesStage`
(seed '42') → `communityReportsStage` (real OpenAI + real embedder), build the 3 retrievers, call
`runGlobalGate(retrievers, loadV6RealDataset())`, `computeGateVerdict`, and write the audit. Reasoning: the
gate mechanism is shipped and tested (Rule 9 — do not reinvent); M4 is the input swap (heuristic→LLM,
synthetic→real) that reopens the v5 M2 NO-GO with the fix that NO-GO documented as the reopen trigger.

#### Files to edit
- `packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts` (NEW)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v6_m4_gate_emits_valid_verdict` — after seeding the
  real corpus with the LLM extractor + detecting communities + generating reports, `runGlobalGate` +
  `computeGateVerdict` produce a `verdict ∈ {GO, NO-GO}`, all 3 configs are present in the report, and the
  audit file is written. `expect(['GO','NO-GO']).toContain(verdict.verdict)`.
- GREEN: implement the driver (mirror `graphrag-global-gate.integration.test.ts`, swap extractor + corpus + dataset + audit path).
- REFACTOR: extract a `loadV6RealDataset()` helper reading `graphrag-v6-real.json` `.cases`/`.k` (the `corpus` key is ignored by the `EvalDataset` structural type).

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver; the pipeline stages run sequentially per document)

#### Acceptance criteria
- `test_v6_m4_gate_emits_valid_verdict` asserts `['GO','NO-GO'].includes(verdict.verdict)` is `true`.
- The test asserts `report.configs['global']`, `report.configs['hybrid_rerank']`, and `report.configs['graph_bounded']` are each `!== undefined`.
- The test asserts the audit file at `.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md` exists and its content `.includes(verdict.verdict)` after the run.
- The driver uses `createLlmGraphExtractor` (NOT `createHeuristicExtractor`) — asserted by grep in review; the extractor is constructed with `createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! })`.
- The test is gated on `LOOPKNOWLEDGE_PG_URI` (via `describeIntegration`) AND `OPENAI_API_KEY` (via `it.skipIf(!hasOpenAI)`).

#### DoD
- The driver compiles + typechecks; runs green live (real PG + real OpenAI); writes the audit with the real verdict.

## Final Phase — Integration Validation

### Task TF.1 — execute the live gate + record the verdict + CHANGELOG

#### Why this step
Action: run the M4 gate driver live over real Postgres + real OpenAI, capture the true GO/NO-GO verdict and
the per-config `global_sensemaking` recall numbers in the audit, and add the CHANGELOG entry. Reasoning:
the milestone's deliverable IS the honest verdict with real numbers (Rule 3) — a driver that never runs
live proves nothing; the audit is what M5 (or a v7 reopen) consumes.

#### Files to edit
- `.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md` (NEW — written by the driver run)
- `CHANGELOG.md`

#### TDD
- RED: the audit file does not exist before the run.
- GREEN: run the driver live; the audit is written with `verdict`, per-config recall, the exact extractor config (`maxGleanings`, provider), and — on NO-GO — a WHY diagnosis (extraction vs retrieval vs corpus).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- The audit file exists and contains one of the literal strings `GO` or `NO-GO` as the recorded verdict.
- The audit records the per-config `global_sensemaking` recall for `global`, `hybrid_rerank`, `graph_bounded`.
- The audit records the exact extractor config run (`maxGleanings` value + `provider`) for reproducibility.
- On NO-GO, the audit contains a `WHY` / diagnosis section attributing the miss (extraction quality vs retrieval vs corpus) and states the next reopen trigger.
- `CHANGELOG.md [Unreleased] § Added` has an M4 entry citing the recorded verdict honestly.

#### DoD
- `pnpm --filter looprag typecheck` exit 0; the gate driver runs live and records the verdict; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M4 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Live multi-config gate (real OpenAI + M0→M2 LLM extraction → v5 M0 detect → v5 M1 reports → 3-config eval) over the M3 corpus | T0.1 | the M4 gate driver mirrors v5 M2, swaps in the LLM extractor + real corpus |
| 2 | Writes a verdict audit at `.claude/knowledge-base/audits/graphrag-v6-m4-gate-{date}.md` | T0.1, TF.1 | driver writes the audit; TF.1 captures the real numbers |
| 3 | Verdict computed by the existing `computeGateVerdict` (GO iff global beats best baseline on global recall, no local_fact regression, multi_hop OK) | T0.1 | driver calls `computeGateVerdict(report, date)` unchanged |
| 4 | On NO-GO: evidence-backed completion, strategy:'global' stays opt-in, audit states next reopen trigger | T0.1, TF.1 | NO-GO audit contains WHY diagnosis + reopen trigger; flag stays off |
| 5 | On GO: proceed to M5 | T0.1, TF.1 | verdict recorded by the driver; M5 consumes it |
| 6 | No rigging — corpus + extractor config are the M3/M2 artifacts, not tuned per-run (Rule 3) | T0.1, TF.1 | uses the committed `graphrag-v6-real.json` + `createLlmGraphExtractor`; audit records the config; driver asserts a valid verdict, not a GO |

**Coverage: 6/6 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Another NO-GO | MEDIUM | A valid outcome (Rule 3) — but the audit MUST diagnose WHY (extraction quality vs retrieval vs corpus) so M5/v7 has a target; `strategy:'global'` stays opt-in | TF.1 |
| 2 | Local real-OpenAI throttle (~120s/call) makes the full 8-doc run time out | HIGH | Run in background with a generous timeout; `maxGleanings` configurable (single-pass is a valid M0→M2 LLM extraction); the M1 sha-cache makes re-runs zero-LLM; audit records the exact config | T0.1, TF.1 |
| 3 | Stub/heuristic contamination invalidating the semantic verdict | HIGH | Live-only: real embeddings + real reports + real extraction (the v5 M2 discipline); gated on `OPENAI_API_KEY` via `it.skipIf` | T0.1 |
| 4 | The audit path collides with the v5 M2 audit | LOW | The M4 audit is written to a distinct path under `.claude/knowledge-base/audits/` with a v6-M4-specific basename (the v5 M2 audit used a `.txt` extension and a v5-M2 basename) | T0.1 |

## Unresolved Questions

- The exact `maxGleanings` used for the live run — resolved at TF.1: driven by `LOOPKNOWLEDGE_GRAPH_EXTRACTION_GLEANINGS` (default 1); the audit records the actual value for reproducibility. Not a blocker.
- Whether the verdict is GO or NO-GO — genuinely unknown until the live run (that is the milestone's question); both are valid completions. Not a blocker (the driver asserts a valid verdict, not a specific one).

## Failure scenarios

External I/O = OpenAI (extraction + community reports + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the gate test is skipped (not a false pass); no stub verdict is produced |
| Postgres unreachable | `describeIntegration` gates on `LOOPKNOWLEDGE_PG_URI` | the whole suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The real corpus forms no communities even with the LLM extractor | live run | `global` recall reads 0 honestly → NO-GO; the audit diagnoses extraction/corpus as the cause (not a faked GO) |
| `strategy:'global'` falls back to vector (cosine miss) | the global retriever returns no `community_id`-tagged report | that case scores 0 for `global`; contributes to a NO-GO honestly |
| An LLM extraction call fails on one doc | best-effort extract-stage (M0 degrades to accumulated rounds) | ingest of that doc succeeds with a sparser graph; the gate still runs over the rest |
| OpenAI rate-limit mid-run (throttle) | live run over 8 docs | the run is slower but completes; if it exceeds the timeout the run is retried with `maxGleanings=0` and the reduced config is recorded in the audit (honest, not hidden) |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter looprag typecheck` exit 0; the gate driver compiles.
- The gate driver runs live (real PG + real OpenAI) and writes the audit with a valid `verdict ∈ {GO, NO-GO}` + real per-config numbers + the exact extractor config.
- On NO-GO, the audit diagnoses WHY + states the next reopen trigger; `strategy:'global'` stays opt-in.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the recorded verdict honestly.
