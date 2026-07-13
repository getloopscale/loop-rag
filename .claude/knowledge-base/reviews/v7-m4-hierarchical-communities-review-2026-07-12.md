# Review: v7-m4-hierarchical-communities

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial)
**Verdict:** READY_TO_MERGE
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM (1 disclosed variance note), INFO only

## Outcome

ROADMAP-v7 M4 (hierarchical multi-level community reports) is a **valid GATED NO-GO that VINDICATES the
production `c.level = 0` default, honestly reported (Rule 3, ADR-M4-2/3)**. Discover finding: the report stage
is ALREADY multi-level (`listCommunitiesForReport` has no level filter → every Louvain level's community gets
a summary + embedding), so the sole lever gating multi-level retrieval is the global retriever's `c.level = 0`
filter. A self-contained live experiment (real PG + real OpenAI, 18 min, default taxonomy to isolate the
retrieval-level variable) ran three configs in one run: `global_l0` **0.6000**, `global_all` **0.5500**,
`hybrid` **0.7167** (2 Louvain levels this run). Multi-level retrieval **did NOT help** (0.5500 ≤ 0.6000) —
the finer L1/L2 reports out-rank the coarse reports that answer corpus-level questions. The production level-0
default is the right granularity; correctly left unchanged.

## DoD verification (all 4 met)

| DoD | Status | Evidence |
|---|---|---|
| Reports at level-0 AND deeper levels; retriever generalizable beyond level-0 | ✅ | reports stage already multi-level (verified all levels populated); in-test `createAllLevelsGlobalRetriever` omits `c.level=0`; `allEmb > l0Emb` asserted |
| Live gate records multi-level vs single-level delta — GO or valid NO-GO | ✅ | one `runEvaluation` over 3 configs same-run; global_all 0.5500 vs global_l0 0.6000 → valid NO-GO |
| Cost bounded/metered (sha-cache + ceiling) | ✅ | existing report stage (sha-cache + ceiling); hierarchy depth `levels=2` recorded |
| Wiring triad: caller + live test proving multi-level reports land + retrievable + metric observed | ✅ | the live test (caller) + `allEmb>l0Emb` + `levels>=2` + `global_all`/`global_l0` recall recorded |

## Anti-pattern check (the M3 BLOCKER) — ABSENT

The evidence-writing driver DERIVES every field from computed values (`${fmt(l0)}`, `${fmt(all)}`, `${fmt(hyb)}`,
`${levels}`, `${allLevelsHelped}`, `${clearedHybrid}`, `${clearedHybrid ? 'pass' : 'partial'}`); grep for
result literals (0.55/0.60/0.7167/levels=2) in the test → ZERO hits. The `toContain`/`toMatch` assertions
validate interpolated structure, not stale literals. The M3 lesson was applied.

## Honesty assessment (Rule 3)

Honest NO-GO: global_all (0.5500) < global_l0 (0.6000), neither clears hybrid (0.7167); `outcome: partial`
correctly derived; the "vindicates level-0 / no production change" conclusion is provable (`git diff` shows
zero production `src/` changes — `global-retriever.ts:69` `c.level = 0` intact). The run-to-run hierarchy-depth
variance (2 levels this run vs the preview seed's 3) is disclosed LLM-extraction noise, not a contradiction;
the conclusion direction (all-levels ≤ level-0) holds in both.

## Spawned agent (audit trail)
- Independent fresh-eyes reviewer (single adversarial pass; anti-pattern grep + git-diff scope check + DoD trace).

## Handoff decision
READY_TO_MERGE — close M4 (checkbox flip + roadmap-run) and advance to M5.
