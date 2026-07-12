# Review: graphrag-v6-m5-gqsr

**Date:** 2026-07-12
**Reviewers (spawned agents):** 1 fresh-eyes (driver + measurement honesty + reframing, `abc76a2fda0e0b009`)
**Findings:** READY_TO_MERGE (1 INFO — closed)
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v6 M5 — GQSR north-star proof (0 → >0). Plan `.claude/knowledge-base/plans/graphrag-v6-m5-gqsr-plan.md`
(SHIPPABLE 98.0), blueprint `.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m5-gqsr-blueprint.md`.
Commits `78988f3` (plan) → `aae60da` (T0.1 driver) → `c72e2d9` (evidence + posture + CHANGELOG).

## The result — GQSR 0 → 0.3667 (north-star met, honest)

Over the real M3 corpus (real Postgres + real OpenAI):

| Retrieval path | global_sensemaking recall | evaluated / errored |
|---|---|---|
| default hybrid+rerank | 0.0000 | 7 / 0 |
| default graph-bounded | 0.0000 | 7 / 0 |
| `strategy:'global'` + heuristic | 0.2167 | 7 / 0 |
| `strategy:'global'` + LLM | **0.3667** | 7 / 0 |

The **default** retrievals score 0.00; `strategy:'global'` + the LLM extractor scores **0.3667** → **GQSR
0 → >0** on a real corpus (the v6 north-star). The heuristic-contrast experiment measured the same corpus
with the heuristic extractor = **0.2167**, a **+0.1500** LLM advantage.

## Honest reframing (Rule 3) — the milestone's defining review dimension

The M5 DoD hypothesized "the heuristic extractor records GQSR = **0**". Measurement **refutes** that on an
entity-rich corpus: the heuristic reaches **0.2167** (it forms communities over prose dense with real named
entities — a probe found 4 level-0 communities; the v5-M2 zero was specific to entity-sparse thematic prose).
The milestone reports this truthfully across the evidence, posture doc, and CHANGELOG — it does NOT rig the
corpus, force a heuristic-0, or move goalposts. The v6 differentiator over an entity-rich corpus is community
**QUALITY** (typed entities + described relationships → +0.15 recall), not binary formation. The reviewer
independently confirmed this framing is fair: the north-star rests on the correct pre-v6 baseline (the
shipping default {hybrid, graph} retrievers at 0.00), which is independent of the heuristic result.

## Cross-validation — clean

The driver faithfully mirrors the M4 gate driver, swapping ONLY the extractor (LLM → `createHeuristicExtractor`).
Reports still real-OpenAI (the extractor changes the graph, not the report step); reports-once-at-end; gated on
PG+OpenAI; asserts a valid run + evidence recorded (not a forced heuristic value). Delta math correct
(0.3667 − 0.2167 = 0.1500). All ADRs honored (M5-1 measure not assume; M5-2 reuse the driver; M5-3 GQSR>0 is
the LLM run; M5-4 cost guardrail recorded). Coverage Matrix 6/6.

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| — (load-bearing check) | is 0.2167 contaminated by a stale report cache? | **PASSES** — `truncateAll()` (`_helpers/db.ts:37`) TRUNCATEs `graph_community_reports` + `graph_extraction_cache` in `beforeEach`; the heuristic reports were freshly generated. Genuine measurement. |
| — | 54.5s runtime (vs M4's ~15min) — suspicious? | Explained: normal un-throttled OpenAI latency (M4's ~120s/call was transient throttling); recall is deterministic w.r.t. latency; no timing figure is claimed in any artifact. |
| INFO | `evaluated=7` (whole-config) sits next to a stratum-scoped recall (3 global cases) — a reader could conflate them | Closed — added a one-line note to the evidence distinguishing the whole-config health count from the stratum-scoped recall; `errored=0` is the load-bearing signal. |

## Posture recommendation — sound

`strategy:'global'` STAYS opt-in (fail-closes to vector), evidence-backed by three concrete reasons (0.37 is
partial → would regress non-global query classes; corpus-conditional; cost) with concrete, measurable relax
conditions (per-collection level-0 community count > 0, a query-class router signal, re-measured recall > baseline).
Not a blanket flip.

## Evidence (100% functional)

- Live run: 1/1 pass, real PG + real OpenAI; evidence file records recall_llm 0.3667, recall_heuristic 0.2167,
  delta 0.1500, errored=0 all configs.
- The genuine-measurement guarantee: `truncateAll` wipes the report + extraction caches before the run.
- `pnpm --filter @usetheo/rag typecheck` exit 0; core contract suite 833/833 (unchanged by an integration test).

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, zero open HIGH. M5 is honest: the measured heuristic 0.2167 is reported
truthfully, the DoD hypothesis is openly declared refuted, and the GQSR-0→>0 north-star is legitimately met on
the correct baseline. **ROADMAP-v6 (M0-M5) is complete on `develop`.** Release (develop→main merge + tag) is the
Rule-4 human-gated step.

## Spawned agents (audit trail)

- `abc76a2fda0e0b009` — M5 driver + measurement honesty + reframing review (READY_TO_MERGE).
