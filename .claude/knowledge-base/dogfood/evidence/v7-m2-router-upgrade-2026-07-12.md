---
scenario: v7-m2-router-upgrade
date: 2026-07-12
operator: v7-m2-router-upgrade-driver
outcome: partial
summary: LLM classifier accuracy 0.8571 > heuristic 0.7143 (multi_hop 0->0.50), BUT the expanded policy is suboptimal on this corpus — vector/hybrid dominate; per-class routing does not beat a single strong retriever
---

# ROADMAP-v7 M2 — upgraded router (LLM classifier + expanded policy), real corpus + real embeddings

<!-- machine-readable: llm_accuracy=0.8571 heuristic_accuracy=0.7143 classifier_multi_hop_recall=0.5000 router_gs=0.6000 router_mh=0.5000 router_lf=1.0000 hybrid_gs=0.7167 hybrid_mh=1.0000 -->

The seed now embeds chunks with the REAL OpenAI embedder (fair vector/hybrid — the M1 vector=0
artifact is gone). Small-N caveat: 3 global_sensemaking / 2 local_fact / 2 multi_hop gold cases.

## (A) LLM classifier accuracy vs the heuristic (M1 = 0.7143) — GAINED ✓
- overall: **0.8571** (heuristic 0.7143) — a real improvement.
- per-class recall: global_sensemaking 1.0000, local_fact 1.0000, **multi_hop 0.5000** (heuristic 0.00 →
  the LLM correctly classified 1 of the 2 semantic multi_hop questions).
- **The classifier upgrade delivered its accuracy gain** — the DoD's "raise accuracy to the target" is met.

## (B) per-stratum recall_at_k — upgraded router vs each explicit strategy
| stratum | router_v2 | global | graph | hybrid | vector |
|---|---|---|---|---|---|
| local_fact | 1.0000 | 1.0000 | 1.0000 | 1.0000 | 1.0000 |
| global_sensemaking | 0.6000 | 0.6000 | 0.0000 | **0.7167** | **0.7167** |
| multi_hop | 0.5000 | 1.0000 | 0.2500 | **1.0000** | **1.0000** |

## Honest reading (Rule 3, ADR-M2-4) — MIXED result

**The classifier upgrade WORKED, but the routing policy is SUBOPTIMAL on this corpus.** With fair (real)
embeddings, the finding is the opposite of the M1 (vector=0-artifact) picture:

1. **vector / hybrid DOMINATE** once embeddings are fair: hybrid scores 0.7167 on global_sensemaking and
   1.0000 on multi_hop — higher than the policy's routed strategies.
2. **The expanded policy is WRONG for this corpus:**
   - `global_sensemaking → global` (0.60) is WORSE than hybrid/vector (0.72).
   - `multi_hop → graph` (0.25) is FAR worse than hybrid/vector/global (1.00). The policy's premise
     ("graph beats vector on multi_hop", v5 M20) does NOT hold on the M3 corpus with real embeddings.
3. **Therefore router_v2 (0.60 gs / 0.50 mh / 1.00 lf) does NOT beat a single strong retriever** — using
   **hybrid for everything** (0.72 / 1.00 / 1.00) beats per-class routing here. On THIS small entity-rich
   corpus, retrievers do not specialize enough for per-class routing to pay off.

**M2 verdict (honest):** the classifier upgrade is a real accuracy win (0.71→0.86, multi_hop 0→0.50) and is
retained; but the routing-policy expansion has NO recall payoff on this corpus (a valid gated outcome,
ADR-M2-4) — it actually underperforms a single strong retriever. The policy premise (per-class specialization)
is REFUTED here. **Reopen/next:** revise the policy from evidence (e.g. default to hybrid; route to global
only when a query is aggregative AND the corpus is community-rich) — a data-driven policy is the real lever,
and the LLM classifier is the enabler once a policy that specializes exists. This is exactly the honest
signal the milestone-by-milestone cadence exists to surface.
