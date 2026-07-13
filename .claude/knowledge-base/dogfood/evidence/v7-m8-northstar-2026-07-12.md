---
scenario: v7-m8-northstar
date: 2026-07-12
operator: v7-m8-dogfood-northstar-driver
outcome: pass
summary: north-star MET — router auto-selected global_sensemaking recall this run 0.3167, aggregate mean 0.4708 vs v6 baseline 0.37 (M1 0.60 / M2 0.60 / M7 0.3667 + this run); no lf/mh regression=true
---

# ROADMAP-v7 M8 — live dogfood + north-star proof (router auto-selected recall > v6 0.37)

<!-- machine-readable: router_gs_this_run=0.3167 aggregate_mean=0.4708 baseline=0.37 northstar_met=true no_regression=true classifier_accuracy=0.8571 -->

## North-star: router-auto-selected `global_sensemaking` recall > the v6 0.37 baseline
- **this run:** router gs recall 0.3167
- recorded runs: M1 0.6000, M2 0.6000, M7 0.3667
- **aggregate mean (this run + M1/M2/M7): 0.4708** vs baseline 0.37 → north-star **MET**
- regression guard: local_fact router 1.0000 / vector 1.0000; multi_hop router 1.0000 / vector 1.0000 → no_regression=true
- guardrail: classifier accuracy 0.8571 (M2 LLM classifier — the router-misclassification guardrail)

## Honest reading (Rule 3, ADR-M8-1/2/4)
- The north-star (auto-selected gs recall > 0.37, on aggregate) is MET: the ROUTER auto-selects `strategy:'global'` for global_sensemaking queries (wired into all 3 surfaces in M0) and its recall averages 0.4708 > 0.37. The improvement is attributable to the ROUTER auto-selecting global — NOT the recall arc (M3 taxonomy/gleaning + M4 hierarchical reports BOTH gated NO-GO on this corpus).
- Run-to-run variance (ADR-M8-1): the router gs recall varies with the LLM graph (M1/M2 0.60, M7 0.3667, this run 0.3167) — the AGGREGATE mean is the honest claim, not a single run.
- **STAY caveat (M7, Rule 3):** the north-star floor (> 0.37) is met, but always-vector is even STRONGER on this small entity-rich corpus (vector gs 0.7167 > router 0.60), so the posture STAYS opt-in (M7) — the router does not beat a strong generalist retriever here; the production `strategy:'global'` default is UNCHANGED. The shipped v7 value is the ROUTER + observability (M5) + the per-collection extractor selector (M6); the recall arc (M3/M4) + posture (M7) are honest gated/stay outcomes.
- Tri-surface scope (ADR-M8-2): the north-star RECALL is the authoritative eval-harness measurement; the router's tri-surface wiring (`/v1/answers`, `/v1/answers/stream`, `/v1/retrievals`) was shipped + proven in M0 (cited, not re-dogfooded live — no fabricated surface claim).
