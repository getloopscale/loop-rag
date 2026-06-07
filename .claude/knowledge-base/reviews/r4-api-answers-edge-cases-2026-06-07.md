# Discover Edge Case Review — r4-api-answers

**Date:** 2026-06-07
**Discovery plan analyzed:** `.claude/knowledge-base/discoveries/plans/r4-api-answers-plan.md` v1.0
**Research questions analyzed:** 7
**Edge cases found:** 6 (MUST FIX: 0, SHOULD TEST: 4, DOCUMENT: 2)
**Verdict:** **DISCOVERY PLAN OK** (no MUST FIX; SHOULD TEST items absorb as halt-loop checkpoints during `/discover-execute`)

## Per-question checklist applied

| Q | Refs verified | Method sound | Time fits budget | Interpretation deterministic | Dependencies clear | Stop criterion explicit |
|---|---|---|---|---|---|---|
| Q1 | ✅ 3/3 | ✅ Read+Read+Read | ⚠️ tight — see EC-1 | ✅ structural (table rows) | ✅ standalone | ✅ 5-row table |
| Q2 | ✅ 2/2 | ✅ Read+Read | ⚠️ file size off-by-2.5x — see EC-2 | ✅ structural | ✅ standalone | ✅ 4-row table |
| Q3 | ✅ 2/2 (chat.js + utils dir) | ✅ Read+Grep | ✅ fits 20min | ⚠️ envelope may be implicit — see EC-3 | ✅ standalone | ✅ 3+1 rows |
| Q4 | ✅ 1/1 | ⚠️ 1010-line file — see EC-4 | ⚠️ tight if read-in-full | ✅ structural | depends Q1 lightly | ✅ ≥5 most-relevant tests |
| Q5 | ✅ deps files | ✅ Read+Read+Find | ✅ fits | ⚠️ may surface 3rd option not (litellm vs SDKs) — see EC-5 | ✅ standalone | ✅ comparison table |
| Q6 | ✅ greps over real files | ✅ Grep+Grep+Read | ✅ fits | ✅ deterministic (commands are recorded in docstrings) | ✅ standalone | ✅ tools table |
| Q7 | ✅ test dirs | ✅ Find+Find+Grep | ✅ fits | ⚠️ "cost containment" requires synthesis — see EC-6 | depends Q4 lightly | ✅ pattern table |

All 10 cited `.claude/knowledge-base/references/...` paths resolve on-disk (pre-validated at plan-commit time `73c9704`). Zero fabricated citations.

## SHOULD TEST (halt-loop checkpoints to add)

### EC-1: Q1 R2R budget — `retrieval_service.py` is 2090 LoC (not noted in plan)

- **Affected question:** Q1
- **Family:** Method (file-size surprise) / Scope (risk of full-read)
- **Scenario:** Plan says "Read retrieval_service.py (the `rag` service method)" without size estimate. The file is 2090 LoC. If the halt-loop agent reads in full it burns ~2k tokens just for Q1.b, leaving little budget for Q1.c-e + Q4-Q7.
- **Suggested halt-loop checkpoint:** Before reading `retrieval_service.py`, run `grep -n "def rag\|async def rag\|class.*Service" retrieval_service.py` to locate the rag method, then `Read` with `offset` + `limit=200` to read ONLY that section. Fail loud if rag method not found.

### EC-2: Q2 LlamaIndex — `citation_query_engine.py` is 506 LoC (plan said ~200 LoC, 2.5× off)

- **Affected question:** Q2
- **Family:** Method (estimate drift)
- **Scenario:** Plan's "full file — ~200 LoC" estimate is wrong; file is 506 LoC. Still readable but the wrong estimate could mislead the halt-loop's question-budget heuristic.
- **Suggested halt-loop checkpoint:** Read in full (file is still small enough — 506 LoC fits one Read call). When updating the blueprint, note actual LoC vs plan estimate so future discovery plans calibrate better.

### EC-3: Q4 test_citations.py — 1010 LoC requires grep-first

- **Affected question:** Q4
- **Family:** Method (file-size surprise) / Budget
- **Scenario:** Plan suggests `head -300` + `grep "def test"`. The "head -300" approach loses tests defined at line 500+. If the most-relevant tests cluster in the latter half, the 5-tests target may be under-served.
- **Suggested halt-loop checkpoint:** Use `grep -n "def test_" .claude/knowledge-base/references/r2r/py/tests/unit/retrieval/test_citations.py` FIRST to get the full test inventory + line numbers. Then `Read` with explicit offset for the 5 most-relevant tests (target: marker extraction, empty corpus, invalid marker, deleted-chunk reference, multi-marker sentence). NOT first 300 lines.

### EC-4: Q5 LlmProvider abstraction may surface a 3rd option

- **Affected question:** Q5
- **Family:** Interpretation
- **Scenario:** Plan compares R2R + LlamaIndex via "litellm vs per-provider SDKs" binary. R2R may use BOTH (litellm as default + override slots) OR may have its own custom provider abstraction layered on top.
- **Suggested halt-loop checkpoint:** The comparison table MUST accept a third column value like "hybrid (litellm default + custom override)" or "custom abstraction over per-provider SDKs". Plan instructs binary — relax to "categorize honestly, even if categorization invents a new bucket".

## DOCUMENT (accepted risks)

### EC-5: AnythingLLM error envelope may be implicit (no formal shape)

- **Accepted risk:** AnythingLLM is a chat UI app (Node + Express), not a pure RAG API. Its error handling may delegate to Express's default error middleware without a formal `{error, detail}` envelope. The plan's Q3 sub-point (c) (envelope shape) may therefore answer "no explicit envelope; errors propagate as `{ message, code }` from Express defaults OR are not formalized". This is a legitimate answer — the blueprint must accept it and recommend rc.13 retrievals contract `{error, detail}` as the canonical shape regardless. NOT a method failure; an interpretation outcome.

### EC-6: Q7 cost-containment "recommendation" is synthesis, not data extraction

- **Accepted risk:** Q7 asks for both data extraction (what do R2R + LlamaIndex do?) AND synthesis (what should WE do?). The synthesis step is judgment, not citation-derived. The blueprint's Q7 row will carry a recommendation that reads as "informed opinion + 2 cited precedents", not as a citation-only fact. Per `discover-plan.md` Quality Rule 8 ("A discovery plan ASKS questions; it doesn't answer them"), the answer column may legitimately blend cited precedent + synthesized recommendation. Tag the recommendation row explicitly so `/discover-confidence` doesn't penalize it as low-citation-density.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 (EC-1) | 0 |
| Q2 | 1 | 0 | 1 (EC-2) | 0 |
| Q3 | 1 | 0 | 0 | 1 (EC-5) |
| Q4 | 1 | 0 | 1 (EC-3) | 0 |
| Q5 | 1 | 0 | 1 (EC-4) | 0 |
| Q6 | 0 | 0 | 0 | 0 |
| Q7 | 1 | 0 | 0 | 1 (EC-6) |
| **Total** | **6** | **0** | **4** | **2** |

**Verdict:** **DISCOVERY PLAN OK**

Zero MUST FIX. The 4 SHOULD TEST items are halt-loop checkpoint refinements (file-size surprises + interpretation relaxations) that `/discover-execute` should honor in-flight, without re-cutting the plan. The 2 DOCUMENT items are accepted-risk acknowledgments — the blueprint may produce non-citation-pure answers for AnythingLLM envelope (Q3.c) and Q7 cost-containment recommendation, and that's OK.

## Recommended action

1. Proceed directly to `/discover-execute r4-api-answers` (no plan revision needed).
2. The halt-loop driver should fold the 4 SHOULD TEST checkpoints into per-iteration self-checks (e.g., "before reading a file with > 500 LoC, grep-first").
3. The 2 DOCUMENT risks become inline notes in the blueprint when synthesizing those specific rows.

## Cross-references

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-answers-plan.md` v1.0 (commit `73c9704`)
- Cycle SoT: `.claude/rules/cycle-discover.md`
- Golden rule: `.claude/rules/discover-blueprint-golden-rule.md`
- Sibling pattern (prior slice): `.claude/knowledge-base/reviews/r4-api-retrievals-edge-cases-2026-06-07.md`
