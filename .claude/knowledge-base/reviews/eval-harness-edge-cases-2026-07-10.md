# Discover Edge Case Review — eval-harness

Date: 2026-07-10
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/eval-harness-plan.md
Research questions analyzed: 7
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

All 10 cited `references/` paths were verified to exist (zero fabricated citation). anythingllm
correctly excluded via ADR D2 (no eval module — grep empty). Corner coverage 4/4. The plan is sound;
the notes below refine execution, none block `/discover-execute`.

## MUST FIX

(none)

## SHOULD TEST

### EC-1: strongest determinism evidence for Q1 may be the retrieval-metric tests (pure math, no mock), not `test_base.py`
- **Affected question:** Q1
- **Family:** Interpretation
- **Scenario:** Q1's Fase A greps `test_base.py`/`test_dataset_generation.py` for `Mock|patch`. But the
  purest determinism evidence is that **retrieval metrics (HitRate/MRR) need NO mock at all** — they are
  pure set/rank math. The investigator may under-report determinism if it only looks at LLM-evaluator
  mocking.
- **Suggested halt-loop checkpoint:** In Q1 Fase B, also check whether `evaluation/retrieval/` has its
  own test with zero LLM mock (pure-math assertion) and record it as the deterministic-tier proof.

### EC-2: Q3 dependency versions are likely unpinned in r2r's cookbook
- **Affected question:** Q3
- **Family:** Citation
- **Scenario:** `r2r/docs/cookbooks/evals.md` installs Ragas via `%pip install ragas langchain-openai -q`
  with no version pin. Q3 asks for "versions"; the honest answer may be "unpinned in the cookbook".
- **Suggested halt-loop checkpoint:** If no pinned version is found, Q3 records "unpinned (cookbook uses
  latest)" rather than fabricating a version — cross-ref r2r's `pyproject.toml`/lockfile only if it
  declares ragas as a real dep (it may not — Ragas is cookbook-only).

## DOCUMENT

### EC-3: r2r `test_retrieval.py` is an integration test needing a live server — capture the PATTERN, do not run it
- **Affected question:** Q2
- **Accepted risk:** The value of Q2 is the fixture/conftest/assertion SHAPE (read-only), not executing
  the suite. The plan already says "capture the deterministic vs live split"; execution is never
  attempted inside a discovery cycle (read-only zone). No change needed — noted so the executor does not
  mark Q2 BLOCKED on "can't run it".

### EC-4: Q5 runner evidence is a notebook-style `.md` cookbook — prose flow, not an executable script
- **Affected question:** Q5
- **Accepted risk:** `evals.md` documents the runner as narrative steps (dataset → collect → score →
  report). Extracting the FLOW for the blueprint is the goal; it is illustrative, not a runnable harness.
  The blueprint must label it as a reference flow, not a drop-in. No plan change needed.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 | 0 |
| Q2 | 1 | 0 | 0 | 1 |
| Q3 | 1 | 0 | 1 | 0 |
| Q5 | 1 | 0 | 0 | 1 |

**Verdict:** DISCOVERY PLAN OK — proceed to `/discover-plan-confidence`. The 2 SHOULD-TEST items are
halt-loop checkpoints for `/discover-execute`, not plan rewrites.
