---
slug: global-sensemaking-production-v7
date: 2026-07-12
generated_by: strategic-roadmap-scoping (AskUserQuestion, post-v6-release)
questions_answered: 3
status: completed
---

# Roadmap grill: ROADMAP-v7 — Global-sensemaking in production

Strategic scoping for the v6 successor, decided by the project owner immediately after v6 released
(`v0.0.0-rc.73`). Captured via a 3-question strategic interview (not the 7-turn socratic grill — the owner
was action-oriented and the v6 M5 posture doc had already surfaced the candidate directions).

### Q1 — Strategic theme

**Question:** What is the central strategic theme of ROADMAP-v7? (v6 proved GQSR 0→0.37 with
`strategy:'global'` opt-in; the documented gap is making it trustworthy + auto-selectable + more precise.)

**Recommended:** Global-sensemaking in production (router + recall + trust).

**Owner answer:** **Global-sensemaking in production** — the full arc: query-class router (auto-selects
`strategy:'global'`, the M5-posture relax pre-condition) + push recall above 0.37 (gleaning / entity-type
taxonomy / hierarchical communities) + fallback trust/observability. Take the v6 GO from "manual opt-in
0.37" to "trustworthy, auto, more precise".

### Q2 — North-star

**Question:** What is v7's north-star — the metric that, when it moves, proves v7 won?

**Owner answer:** Derive from the theme (owner delegated the exact metric to me).

**Derived north-star:** On the real corpus, ROUTER-auto-selected `strategy:'global'` achieves
`global_sensemaking` recall_at_k **> 0.37** (the v6 opt-in baseline) with **zero regression on
`local_fact`/`multi_hop`** — the router picks global correctly AND the graph quality improved, both
measured live. Satellites: router misclassification rate low; LLM cost per 1k chunks under the v6 ceiling.

### Q3 — Explicitly out of scope

**Question:** What is explicitly OUT of scope for v7? (out-of-scope decisions prevent feature-creep.)

**Owner answer (all four selected):**
1. **Replacing Louvain / community detection** — v5 M0 Louvain stays; v7 improves the graph/routing that
   feed it (M4 uses Louvain's *hierarchy*, not a new clusterer).
2. **New LLM/embedding providers** — real OpenAI stays the only path; v7 is routing + quality, not provider
   surface.
3. **Agentic / orchestrated multi-hop retrieval** — stays the consuming Agent's job; theo-rag stays a
   measurable single-call primitive; v7 does not become an orchestrator.
4. **Flipping `strategy:'global'` to a hard default without evidence** — the router auto-selects but ALWAYS
   fail-closes to vector; any relax is gated on measured per-collection conditions (M7).

## Outcome

Authored `ROADMAP-v7.md` — 9 milestones (M0-M8), walking-skeleton-first:
- Arc A (router): M0 heuristic router skeleton → M1 accuracy harness + baseline → M2 classifier upgrade.
- Arc B (recall): M3 entity-type taxonomy + gleaning tuning → M4 hierarchical community reports.
- Arc C (trust/production): M5 fallback observability → M6 per-collection auto-extractor → M7 posture-relax
  gate → M8 dogfood + north-star proof + release.
All four out-of-scope decisions are encoded as constraints. SOTA refs (graphrag/lightrag/langgraph/hipporag)
already cloned — no new peers.
