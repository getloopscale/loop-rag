---
scenario: v7-m7-posture-gate
date: 2026-07-12
verdict: STAY
---

# ROADMAP-v7 M7 — reopened default-posture gate (auto-selected router vs always-vector)

<!-- machine-readable: router_gs=0.3667 vector_gs=0.7167 router_lf=1.0000 vector_lf=1.0000 router_mh=1.0000 vector_mh=1.0000 relax_condition_met=false posture_verdict=STAY -->

Consumes the router (M2 policy) + recall (M3/M4) + per-collection selection (M6). Same-run fair-embedding comparison (ADR-M7-1) over the real 8-doc corpus (small-N caveat: 3 gs / 2 lf / 2 mh gold cases).

## Per-stratum recall_at_k (auto-selected router vs always-vector, same run, real embeddings)
| stratum | router (auto-selected) | vector (default) |
|---|---|---|
| global_sensemaking | 0.3667 | 0.7167 |
| local_fact | 1.0000 | 1.0000 |
| multi_hop | 1.0000 | 1.0000 |

## Posture verdict: STAY
- The auto-selected router does NOT beat always-vector on global_sensemaking (router 0.3667 vs vector 0.7167) → the RELAX condition is NOT met. **STAY-opt-in**: the posture ceiling holds. This is a valid, evidence-backed outcome (Rule 3, ADR-M7-3) — on this small entity-rich corpus a strong generalist retriever (vector) already covers the corpus, so relaxing the opt-in would REGRESS quality vs the vector default. The production strategy:'global' default is UNCHANGED.
- Next reopen trigger: a LARGER corpus where community reports beat vector for corpus-level questions, OR a per-collection signal (M6) identifying collections where auto-selected global measurably beats vector. Until then the router stays OPT-IN (fail-closing to vector); the production strategy:'global' default is unchanged.
