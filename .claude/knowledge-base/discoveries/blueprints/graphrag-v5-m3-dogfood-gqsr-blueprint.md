# Blueprint — ROADMAP-v5 M3: Live dogfood + GQSR instrumentation

> Deep-research supplement for M3. Grounded in a full READ of the dogfood-run harness + the M2 NO-GO
> reality. Authored 2026-07-12 (DISCOVER of v5 M3). North-star: **GQSR (Global-Query Success Rate)**.

## The honest framing (load-bearing — Rule 3)

M2's gate returned **NO-GO**: `strategy:'global'` retrieves nothing on the stage-1 corpus because the
heuristic (non-LLM) extractor forms no communities over single-sentence thematic prose. So M3's dogfood
will HONESTLY show `strategy:'global'` returning a **vector-fallback answer**, not a true global answer,
and **GQSR will read ~0**. That is the CORRECT outcome: M3 ships a *working measurement of a
not-yet-working capability*, so a future functioning global-sensemaking (after LLM extraction / a richer
corpus — the M2 reopen trigger) becomes detectable release-over-release. **Faking a passing global
answer (accepting the vector fallback as "global") would be dogfood theatre and violate the honesty
rule.** The ROADMAP-v5 M3 DoD says "records the outcome" / "GQSR computed + emitted as a metric" — the
metric WIRING is the deliverable, not a green GQSR. M4 (DRIFT) is explicitly "GATED on GQSR stall" — the
roadmap presupposes GQSR may read low and that reading prescribes M4.

## Coverage Corner 1 — Integration tests

- Dogfood scenarios are glob-discovered (`packages/api/dogfood/scenarios/s*/scenario.ts`, `runner.ts:135,404`),
  run sequentially, and become `outcome:'fail'` if they throw (`runner.ts:414-424`). A new
  `sN-global-sensemaking/scenario.ts` folder is auto-discovered — zero manifest, zero runner edit for
  discovery (ADR D7). Template: `s016-answers-strategy/scenario.ts` (already exercises `strategy:'graph'`
  across API/SDK/MCP).
- The runner + metering + evidence are unit-testable (`runner.test.ts` exists); GQSR/cost math should be
  a pure helper with unit tests (parsimony — no NL classifier).

## Coverage Corner 2 — Dependencies

- **No new external dep.** M3 reuses the dogfood harness (`runner.ts`, `_helpers/*`), `metering.ts` +
  `pricing.ts` (token/cost ledger), and the M2 `strategy:'global'` surface (already reachable on
  API/SDK/MCP: `answers.ts:69,138`, `sdk/resources/answers.ts:10`, `mcp/tools.ts:152`).

## Coverage Corner 3 — Tools

- Evidence: `_helpers/evidence.ts` `EvidencePayload` (`:37-51`) + `buildFrontmatter` (`:87-116`) — M3 adds
  `gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested` as NEW extension
  keys (the judge ignores unknown keys, `:115` — non-breaking, ADR D4). Requires editing `EvidencePayload`
  + `buildFrontmatter` + the runner payload assembly (`runner.ts:447-459`).
- Metering gap: `meteringLlmProvider` under-reports `generateStream` completion tokens (`metering.ts:52-58`)
  — verify M1 report generation + any global synthesis go through `generate`, not `generateStream`.

## Coverage Corner 4 — Techniques (the harness, cited)

- Scenario signature: `export default async function run(ctx: ScenarioContext): Promise<ScenarioResult>`
  (`s016:33`); `ScenarioContext = {baseUrl, fetch, sdk, mcp}` (`scenario-context.ts:13-20`).
- Seed: `seedReadyDoc(ctx, CORPUS)` (`seed-doc.ts:17-46`) — collection + `/v1/documents/raw` + poll to `ready`.
- Answer across surfaces (s016:67-87): HTTP `POST /v1/answers {strategy}`, `ctx.sdk.answers.create({strategy})`,
  `ctx.mcp.callTool('ask', {strategy})`. M3 swaps `'graph'`→`'global'` + a global-aggregative question.
- Direct-PG assertion (s016:44-60): a `Pool` on `LOOPKNOWLEDGE_PG_URI` asserts the path was exercised. M3's
  analogue asserts `graph_communities` (+ reports) populated for the collection — which will read EMPTY
  today (gap #1 below) unless the runner is extended.
- Verdict (`runner.ts:77-106`): `DOGFOOD_PASS`/`_PASS_WITH_CAVEATS`/`_REGRESSION`/`_BLOCKED`; WARN-only,
  always exits 0.
- Frontmatter (dogfood-golden-rule § 5): 5 required fields (`scenario`, `date`, `operator`, `outcome`,
  `summary`) + the dogfood-run extensions.

## ADRs (decisions for the M3 plan)

- **ADR-M3-1 — Extend the dogfood runner to build communities + reports.** GAP #1: `runner.ts:255-262`
  passes only `graphExtraction:true` — NOT `graphCommunities`/`graphCommunityReports`/`communityStore`/
  `llmProvider`. So `graph_communities` is empty in the harness → global fail-closes to vector 100% of the
  time and the scenario cannot even ATTEMPT a global answer. M3 must extend the runner ingest wiring
  (enable detection + reports, injecting the real LLM+embedder) — a real code change, not just a scenario.
  Alternative: set the env flags only — rejected (the runner constructs the executor directly, not via the
  worker env path).
- **ADR-M3-2 — Define GQSR + "accepted" honestly.** GQSR = accepted-global-answers / global-queries. The
  scenario DECLARES its query as `global` (it authored the aggregative question — no runtime NL classifier;
  YAGNI). "Accepted" = a non-empty answer PROVABLY from `strategy:'global'` (community reports populated for
  the collection AND the answer is non-empty AND not a vector fallback). This legitimately reads
  **rejected/0** today (M2 NO-GO). Alternative: accept any non-empty answer — rejected (dogfood theatre;
  the vector fallback is non-empty but not a global answer).
- **ADR-M3-3 — cost-per-1k-chunks satellite.** Capture `chunks_ingested`, compute
  `openai_cost_usd / (chunks_ingested / 1000)`, add both to `EvidencePayload` + frontmatter. Alternative:
  total cost only (existing) — rejected (the north-star satellite is a per-scale-normalized cost).
- **ADR-M3-4 — Additive evidence extension keys.** New GQSR/cost keys are extension fields the judge
  ignores if unknown (non-breaking). No change to the 5 required frontmatter fields.
- **ADR-M3-5 — WARN-only preserved.** M3 obeys `cycle-dogfood-run.md` verbatim — a low GQSR is a WARN
  signal recorded in evidence, NEVER a hard gate (the dogfood-run golden-rule invariant). A ~0 GQSR does
  not fail the run; it is the honest measurement.

## Baseline map (sha e0ff65f)

| Area | File | M3 extends |
|---|---|---|
| runner orchestrator + ingest wiring | `packages/api/dogfood/runner.ts:255-262, 447-459` | enable communities+reports (ADR-M3-1); add GQSR/cost payload |
| template scenario | `packages/api/dogfood/scenarios/s016-answers-strategy/scenario.ts:33-90` | copy → `sN-global-sensemaking` (strategy:'global', global question, assert communities) |
| scenario ctx / seed / assert | `_helpers/{scenario-context,seed-doc,dogfood-assert}.ts` | reuse |
| evidence + frontmatter | `_helpers/evidence.ts:37-51, 87-116` | add gqsr/gqsr_*/cost_per_1k_chunks/chunks_ingested |
| metering + pricing | `dogfood/{metering,pricing}.ts` | reuse; watch the generateStream token gap |
| strategy:'global' surfaces | `answers.ts:69,138`; `sdk/resources/answers.ts:10`; `mcp/tools.ts:152` | reached by the scenario (already wired in M2) |
| M2 NO-GO evidence | review + audit 2026-07-12 | cited — why GQSR reads ~0 today |

## Honest gaps flagged for the plan

1. The dogfood runner does NOT build communities/reports today (ADR-M3-1) — a real code change is required before the scenario can attempt a global answer.
2. Even with communities built, global recall is 0.00 on the current corpus (M2 NO-GO) → GQSR reads ~0. This is the honest measurement, not a failure to fix in M3.
3. GQSR + cost-per-1k-chunks do NOT exist — both net-new in the evidence payload.
4. The `meteringLlmProvider` `generateStream` token gap could under-report cost if report/global synthesis streams.

## Prior art consumed

- `graphrag-v5-m2-strategy-global-blueprint.md` + review/audit (the NO-GO reality).
- `.claude/rules/cycle-dogfood-run.md` + `dogfood-run-golden-rule.md` (the WARN-only + frontmatter contract).
- The dogfood total program (`[[project-dogfood-total-program]]`) — M3 is the global-sensemaking scenario within it.
