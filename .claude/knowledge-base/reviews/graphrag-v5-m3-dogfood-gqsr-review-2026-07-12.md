# Review: graphrag-v5-m3-dogfood-gqsr

**Date:** 2026-07-12
**Reviewers (spawned agents):** 2 fresh-eyes re-verification agents (HIGH accept-signal, MEDIUM prose) + prior multi-agent pass
**Findings:** 2 actionable (HIGH: 1, MEDIUM: 1) — both RESOLVED
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v5 M3 — dogfood + GQSR north-star. Goal: enable the dogfood-run harness to emit a
GQSR (Global-Query Success Rate) metric measured by a live `strategy:'global'` scenario, with a
`cost_per_1k_chunks` satellite guardrail. Plan: `knowledge-base/plans/graphrag-v5-m3-dogfood-gqsr-plan.md`
(SHIPPABLE 96.4). Commits: `ee940f9` (discover) → `76b1385` (plan) → `28e0bec` (feat) →
`499fec2` (live evidence) → `f58e095` (HIGH+MEDIUM fix) → `64dd718` (last MEDIUM line).

## HIGH findings (resolved)

### F1: GQSR accept signal was a weaker proxy than plan D2 promised — RESOLVED
- Severity: HIGH → RESOLVED
- Found by: prior review pass (Reviewer 2 NEEDS_FIXES)
- Original defect: the accept criterion credited a global answer merely because `graph_communities`
  were populated in the DB ("communities exist"), not because the answer provably came from the
  global retriever. A `strategy:'global'` query whose cosine misses falls back to vector yet would
  still have been counted — over-credit. Plan D2 promised a "provably non-fallback" signal.
- Fix (`f58e095`): the accept criterion is now `globalRetrievalReturnsReports && httpAnswerNonEmpty`
  (`scenario.ts:116`). A new `global_retrieval_returns_community_reports` sub-case POSTs `/v1/retrievals`
  with `strategy:'global'` and asserts ≥1 returned chunk carries a string `metadata.community_id`
  (`scenario.ts:77-83`). `communitiesPopulated` is demoted to informative-only (`void communitiesPopulated`,
  `scenario.ts:117`).
- Re-verification (adversarial fresh-eyes agent): **HIGH_RESOLVED.** `metadata.community_id` is set
  ONLY by `createGlobalRetriever` (`global-retriever.ts:138`, `row.id` = `graph_communities.id`); a
  repo-wide grep confirms no other retriever emits it. The vector-fallback branch
  (`retriever-selection.ts:36-51`, `graphWithVectorFallback`) returns bare chunk metadata
  (`vector-retriever.ts:193` = `row.metadata ?? {}`), which the ingest path never populates with a
  `community_id` key (community IDs live only in `graph_communities`/`graph_community_members`). The
  three over-credit holes probed are all sealed: empty results fail `.some()`; a non-string/missing
  key fails `typeof === 'string'`; no non-global retriever emits the tag. The signal now proves the
  GLOBAL path was used, matching plan D2.

## MEDIUM findings (resolved)

### F2: stale in-tree prose contradicted the shipped GQSR=1.0 evidence — RESOLVED
- Severity: MEDIUM → RESOLVED
- Found by: prior review pass + re-verification agent
- Original defect: scenario/expected/test prose asserted "GQSR reads 0 (M2 NO-GO)" while the live
  evidence recorded GQSR=1.0 — a documentation-integrity contradiction.
- Fix (`f58e095` + `64dd718`): all four files reconciled to the honest corpus-dependent framing —
  "GQSR reads 1 on this entity-rich corpus (communities form); it reads 0 on the M2 stage-1
  thematic-prose corpus (no entities → no communities)". The re-verification agent flagged one
  residual line (`scenario.ts:63` inline comment still said "legitimately FAILS today (M2 NO-GO)");
  fixed in `64dd718`. A follow-up grep confirms every remaining "reads 0"/"NO-GO" mention is the
  acceptable M2-corpus contrast, never an absolute claim about the s017 outcome.

## Live evidence (the 100%-functional proof)

Live dogfood re-run AFTER the HIGH fix (real HTTP + Postgres + OpenAI):
- Evidence: `.claude/knowledge-base/dogfood/evidence/2026-07-12-134616-graphrag-v5-m3/`
- Verdict: `DOGFOOD_PASS` (score_cap 100, hard_caps_triggered `[]`)
- 17 scenarios, 106 sub-cases passed, 0 failed, regression=0
- **GQSR = 1.00 (1/1)** — now with the STRONGER accept signal (the global retrieval provably
  returned a `community_id`-tagged report; not a bare non-empty answer, not "communities exist")
- `cost_per_1k_chunks` satellite emitted; p95 = 19.129ms
- `gqsr.test.ts`: 7/7 unit tests pass (ratio, zero-guard, clamp, one-accepted, cost, null-guard)

The re-run is the key evidence: the strengthened accept signal did NOT drop GQSR to 0 — it stayed
1.0 because the global retrieval genuinely returned reports. The signal is now honest AND green.

## Quality gates summary
- `pnpm --filter @usetheo/rag-api typecheck`: PASS (clean)
- `pnpm exec vitest run dogfood/_helpers/gqsr.test.ts`: 7/7 PASS
- Live dogfood-run: DOGFOOD_PASS, 0 regressions
- CHANGELOG `[Unreleased]`: updated (M3 entry reflects the provably-non-fallback accept signal)

## Handoff decision

**READY_TO_MERGE.** Both actionable findings (HIGH over-credit, MEDIUM stale prose) are closed and
independently re-verified by fresh-eyes agents. The GQSR north-star is wired, honest
(provably-non-fallback), and green on real infrastructure. M3 DoD satisfied with live evidence.
