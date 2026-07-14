# Edge-Case Plan Review — v8-m1-hypothesis-test
Date: 2026-07-14 · Tasks: T1.1, T1.2, T2.1 · Edge cases: 2 (MUST FIX: 1, DOCUMENT: 1)

## MUST FIX
### EC-1: router path classifier unspecified
- Task T2.1 · Scenario: "router-auto-selected global" needs a classifier; heuristic vs LLM changes the result.
- Fix: specify `createLlmQueryClassifier` (v7-M2 production posture, 0.8571 accuracy) + report its accuracy via classifierMetrics. ABSORBED into T2.1 (v1.1).

## DOCUMENT
### EC-2: >=3 real ingests are expensive/slow
- Accepted: the corpus is bounded (D3); the M4-hardening (LLM timeout + report cap) prevents hangs; a run that fails is excluded + <3 flagged (Failure scenarios). The cost is inherent to the >=3-run rigor (ROADMAP-v8 hard constraint).

Verdict: PLAN NEEDS ADJUSTMENT (EC-1 absorbed; EC-2 documented)
