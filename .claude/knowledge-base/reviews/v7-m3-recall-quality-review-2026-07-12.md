# Review: v7-m3-recall-quality

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial), 2 passes
**Verdict:** READY_TO_MERGE
**Findings:** 1 BLOCKER (resolved), 1 HIGH (resolved), 1 INFO (resolved)

## Outcome

ROADMAP-v7 M3 (recall quality — entity-type taxonomy + gleaning depth) is a **valid GATED NO-GO, honestly
reported (Rule 3, ADR-M3-3)**. A live experiment (real Postgres + real OpenAI, 29.5 min) re-seeded the real
8-doc corpus with an expanded 8-type taxonomy (the 4 MS-GraphRAG defaults + machine/technology/concept/
publication) + gleaning=1 + real chunk embeddings, producing a **measurably richer graph: 67 typed entities
vs 38** with the default taxonomy. The `strategy:'global'` `global_sensemaking` recall was **0.6833** — it
**did NOT clear the hybrid ceiling** (0.72; hybrid this run 0.7167). On this small entity-rich corpus hybrid
already covers the corpus, so richer extraction does not overtake a strong generalist retriever. Raw
extraction-recall quality is NOT the lever here; the lever is a data-driven per-collection policy (M6). The
global recall (0.6833) clears the north-star floor (> 0.37) with the richer graph documented.

## DoD verification (all 4 met)

| DoD | Status | Evidence |
|---|---|---|
| Expanded taxonomy / tuned gleaning → measurably richer graph (typed-entity coverage up) | ✅ | 67 typed entities vs 38 default (evidence L21) |
| Gate re-run records global_sensemaking recall > 0.37 — OR a valid NO-GO documenting why | ✅ (both halves) | 0.6833 > 0.37 AND a documented NO-GO vs hybrid 0.7167 (ADR-M3-3) |
| Cost under the v6 ceiling; metered | ✅ | gleaning=1 bounded by the extractor ceiling + sha-cache (evidence L30) |
| Wiring triad: caller + live gate integration test recording recall delta + metric observed | ✅ | the live experiment (caller) + `global_recall` + `typed_entities=67` recorded |

## Findings (all resolved before merge)

### BLOCKER-1 (RESOLVED) — driver hardcoded a stale `gleanings=2` literal
The evidence template's summary + header hardcoded `gleanings=2` while the config was `gleanings=1`, and the
assertion `toContain('gleanings=2')` passed by matching the stale prose (the M2 HIGH-1 anti-pattern: a driver
that hardcodes stale content the honest run would overwrite). **Fix (commit 13b6de1):** the summary, header,
machine-readable line, cost line, and the assertion all now derive from `${GLEANINGS}` / `${EXPANDED_ENTITY_TYPES.length}` — the assertion validates the ACTUAL config, and the evidence is regenerable-consistent. **Re-run
(commit 810e1c2):** produced a genuinely-consistent green evidence artifact (no hand-patch). Reviewer confirmed
RESOLVED (grep `gleanings=2` → 0/0 across test + evidence).

### HIGH-1 (RESOLVED) — plan acceptance criterion referenced the stale `gleanings=2`
Plan line 106 AC said `.includes('gleanings=2')`, stale after the ADR-M3-2 throttle pivot. The substance
(Coverage Matrix req #2) is met; the mechanizable AC divergence is documented here rather than editing the
plan post-implement (a cycle-implement anti-pattern). The shipped test now asserts the real config, which is
stronger than the stale AC.

### INFO (RESOLVED) — cosmetic stale gleaning comments
Header/block-name comments still said "gleaning depth 2" (never asserted, never written to evidence — zero
validation weight). Fixed to match the shipped config (commit after 810e1c2); the intentional ADR-M3-2 comment
documenting the 2→1 throttle pivot is retained.

## Honesty assessment (Rule 3)

The gated NO-GO is HONEST — the evidence, CHANGELOG, and commits report the null result (global 0.6833 <
hybrid 0.7167) without spin; `outcome: partial` is correct (not falsely `pass`); the comparison is a real
same-run measurement with real embeddings (the M2 seed fix); the numbers (67 typed entities, 0.6833, 0.7167)
are live run outputs, not fabricated. The run-to-run LLM-extraction variance vs the first run (0.60→0.6833,
55→67 entities) is disclosed, not hidden. No production-path change (test-only + evidence + CHANGELOG).

## Spawned agent (audit trail)
- Independent fresh-eyes reviewer (2 passes: initial adversarial review found BLOCKER-1; re-verification confirmed the fix).

## Handoff decision
READY_TO_MERGE — proceed to close M3 (checkbox flip + roadmap-run) and advance to M4.
