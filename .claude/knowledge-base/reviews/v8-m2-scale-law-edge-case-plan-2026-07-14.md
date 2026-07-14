# Edge-Case Plan Review — v8-m2-scale-law
Date: 2026-07-14 · Tasks: T1.1, T2.1 · Edge cases: 2 (DOCUMENT: 2 — no MUST-FIX)

## DOCUMENT
### EC-1: only 3 size points → weak curve fit
- Accepted: 3 points is the DoD floor (N/2N/4N); fitLogLinear reports R²; a low R² is honestly flagged (the plan's scale-curve null+note handles flat/degenerate/low-R²). More points is a follow-up, not M2.
### EC-2: ~9 real runs (3 sizes × 3 runs) ≈ 90min + real $ cost
- Accepted: inherent to the ≥3-run × ≥3-size rigor (ROADMAP-v8 hard constraint). Sizes bounded small (4/8/16); the M4-hardening (LLM timeout + report cap) prevents hangs; errored runs excluded per M1's honesty invariant.

Verdict: PLAN OK (no MUST-FIX; 2 documented)
