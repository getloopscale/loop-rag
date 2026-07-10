# Review: graphrag-stage1 (ROADMAP M19)

**Date:** 2026-07-10
**Reviewers:** 1 adversarial Explore agent (SQL-injection, idempotency/concurrency, best-effort wiring, extractor robustness, eval stratification, baseline design, scope boundary, DIP) + deterministic gate re-validation
**Findings:** 5 (BLOCKER 0, HIGH 1, MEDIUM 1, LOW 1, INFO 1)
**Verdict:** READY_TO_MERGE

## Disagreement protocol (findings verified empirically, not by vote)

| Finding | Claim | Verdict after verification | Action |
|---|---|---|---|
| H-1 baseline saturates recall@3 = 1.0 on all strata → M20 has no headroom | HIGH | **CONFIRMED** — the 6-doc stub corpus made every stratum trivially perfect, undermining the D3 prove-before-build purpose | **FIXED** — added 8 keyword-competing distractors; baseline now spreads (global_sensemaking recall 0.0, multi_hop mrr 0.42, local_fact 1.0) |
| M-1 extraction failure only console.warn (could be missed in prod) | MEDIUM | Accurate but **intentional** — matches loaders' precedent; extraction is best-effort/derived, chunks already committed | Accepted (documented) |
| L-1 entity cap (64) silently skips new entities | LOW | Accurate — intended (plan), tested, mention_count still accumulates | Accepted |
| I-1 heuristic extraction is noisy (bounded precision) | INFO | By design (ADR D2) — the eval measures whether even a cheap graph has signal | Accepted |

## HIGH (fixed before merge)

### F1: baseline recall saturated → un-improvable gate
- Severity: HIGH → **RESOLVED** (commit b74d28b)
- Evidence: committed baseline showed recall 1.0 for local_fact/global_sensemaking/multi_hop; M20 could not demonstrate a recall win.
- Fix: 8 distractor documents sharing vocabulary with the relational-stratum questions. New baseline: `global_sensemaking` recall **0.0** (the stratum GraphRAG is speculated to win — now maximal headroom), `multi_hop` mrr **0.42** (ranking headroom), `local_fact` **1.0** (vector already wins — graph not expected to help). The prove-before-build gate is now meaningful; NO-GO remains a real possible M20 outcome.

## Cross-validation (plan vs implementation)

| Plan task | Status |
|---|---|
| T1.1 schema + migration 0018 | ✅ committed + tested |
| T1.2 GraphStore upsert (idempotent, race-safe, typed error) | ✅ committed + real-PG tested (6/6, incl. concurrency race) |
| T2.1 dependency-free heuristic extractor | ✅ committed + 6 unit tests |
| T2.2 extract-stage wired flag-gated best-effort | ✅ committed + 3 real-PG tests |
| T3.1 stratified eval (stratum + by_stratum, backward-compat) | ✅ committed + 2 unit tests + suite green |
| T3.2 stratified dataset + recorded baseline | ✅ committed + 2 real-PG tests + baseline JSON |
| T4.1 evidence guard + full-chain validation | ✅ committed + 3 tests |

Coverage: 5/5 DoD items, 0 diverged.

## Verified clean (adversarial)

- **SQL:** all values parameterized via UNNEST arrays; ON CONFLICT arithmetic + `array_agg(DISTINCT …)` union correct; no interpolation of content.
- **Idempotency/concurrency:** batch dedup + unique-index serialization proven by the parallel-write race test.
- **Backward-compat:** flag-off ingest path unchanged (existing pipeline suite green); by_stratum optional → top-level metrics identical to pre-M19 for stratum-less datasets.
- **Scope boundary:** NO graph retriever, NO multi-hop orchestration (that is M20); extract-stage is a pipeline stage.
- **DIP:** GraphStore is a port; domain imports pg as `type` only; extract-stage respects the stage contract.

## Quality gates

- core unit **940 passed** | typecheck **0** (core + api) | lint **0**
- integration (serial, real PG) **20/20**: graph-store isolation + extract-stage + baseline + eval-live + store-stage + workspace-isolation
- `/code-quality` **PASS**, `hard_caps_triggered: []`
- recorded baseline has per-stratum numbers for all 3 strata with real spread

## Handoff decision

**READY_TO_MERGE** — 0 BLOCKER; the single HIGH (baseline saturation) fixed with a regression-strengthened corpus + regenerated baseline; MEDIUM/LOW/INFO accepted with rationale. Stage 1 is proven 100% functional on real Postgres without OpenAI; M20 is now gated on a meaningful per-stratum baseline.
