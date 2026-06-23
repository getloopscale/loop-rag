# Discover Edge Case Review — crag-self-rag

Date: 2026-06-23
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/crag-self-rag-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 1)

## SHOULD TEST

### EC-1: r2r may not implement explicit doc-relevance/groundedness grading (Q5/Q6 weak signal)
- **Affected question:** Q5, Q6
- **Suggested halt-loop checkpoint:** if Fase A in `r2r/py/core/agent/base.py` finds no grading/critique node (r2r's agentic loop may be tool-calling, not CRAG-style grading), record r2r as an "orchestration + deps + test datapoint only" and answer Q5/Q6's grading-specific parts from langgraph; do NOT fabricate an r2r grader that isn't there (Unbreakable Rule 3). The cross-framework contrast is still valid.

### EC-2: notebook prompt strings may span multiple JSON-escaped cell lines (Q3)
- **Affected question:** Q3
- **Suggested halt-loop checkpoint:** when extracting the verbatim grader prompts from the `.ipynb` JSON, reassemble multi-line cell `source` arrays before quoting; cite the notebook path + the identifying node name (not a raw JSON line number, which is noisy per ADR D2).

## DOCUMENT

### EC-3: langgraph adaptive_rag overlaps CRAG + Self-RAG (Q3 router)
- **Accepted risk:** `langgraph_adaptive_rag.ipynb` combines a retrieve-or-not router with both grading styles. Q3 cites it only for the adaptive ROUTER prompt; the CRAG/Self-RAG grader prompts come from their dedicated notebooks. Documented so the executor does not double-count adaptive as a third independent technique — it is the router layer that sits above CRAG/Self-RAG.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q3 | 1 | 0 | 1 (EC-2) | 1 (EC-3) |
| Q5 | 1 | 0 | 1 (EC-1 shared) | 0 |
| Q6 | 1 | 0 | 1 (EC-1 shared) | 0 |

**Verdict:** DISCOVERY PLAN OK (no MUST FIX; 2 SHOULD-TEST folded into halt-loop checkpoints, 1 documented)
