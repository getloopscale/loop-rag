# Discover-Plan-Confidence — r4-api-documents-ingest-at-scale

**Date:** 2026-06-05
**Plan:** `.claude/knowledge-base/plans/discoveries/plans/r4-api-documents-ingest-at-scale-plan.md` (v1.2 post `/discover-edge-cases` absorption + Research Questions table reshape + Coverage Matrix simplification)
**Calibration:** PROVISIONAL_v1 (SOTA defaults)
**JSON sidecar:** [`r4-api-documents-ingest-at-scale-discover-plan-confidence-2026-06-05.json`](./r4-api-documents-ingest-at-scale-discover-plan-confidence-2026-06-05.json)

## Verdict

**SHIPPABLE** — `96.0/100`, zero hard caps. Ready for `/discover-execute`.

## Per-dimension

| Dimension | Score | Contributors |
|---|---|---|
| research_coverage | 100.0 | 4/4 corners populated (Techniques 3, Integration tests 1, Dependencies 1, Tools 1) |
| reference_citations | 100.0 | 29 verified `.claude/knowledge-base/references/` citation(s); 0 fabricated post v1.2 fixes (path `anythingllm/docker-compose.yml` → `anythingllm/docker/docker-compose.yml` corrected) |
| plan_completeness | 100.0 | 10/10 mandatory sections; 4 ADRs (D1 clone prereq · D2 allowlist · D3 time-budget · D4 phase-D-not-skipped); 6 Qs (within 5-10 budget); per-corner ≤ 3 ✓ |
| structural_risk | 73.0 | Smell penalty -27: weak_imperatives 5 + subjective_adjectives 4 + vague_pronouns 2. Accepted under SHIPPABLE band; prose polish is non-blocking. |
| **Weighted (30/30/25/15)** | **96.0** | — |

## Hard caps audit

`hard_caps_triggered: []` (post v1.2 fixes)

Two prior cap fires resolved:
- v1.1 INVALID — parser couldn't find questions (narrative `### RQ1:` blocks vs expected table). Fix: rewrote Research Questions as 7-row → 6-row markdown table per dogfood-run-plan.md canonical shape; consolidated RQ1+RQ4 (architecture + partial-failure are jointly load-bearing).
- v1.2.0 INVALID — `anythingllm/docker-compose.yml` fabricated (actual location is `anythingllm/docker/docker-compose.yml`). Fix: 1-char path correction.

## Strengths

- 4 ADRs cover investigation strategy: clone prereqs + allowlist seed + per-project time budget + discovery-phase non-skip rationale
- 29 cited paths all verify via `Path.exists()` (post v1.2 fix) — operator clone bootstrap is the load-bearing prerequisite, NOT cited paths
- Coverage corners 4/4 cleanly mapped: 3 Techniques (architecture + tenancy + backpressure), 1 Integration tests, 1 Dependencies, 1 Tools
- Joint Q1 (r2r architecture + llama_index partial-failure) is the right consolidation — patterns are co-evolutionary
- 5 SHOULD TEST checkpoints (CKPT-1..5) from `/discover-edge-cases` baked into Halt-loop Checkpoints section
- 5 DOCUMENT caveats (CAV-1..5) baked into per-RQ "Expected answer shape" requirements
- Q1+Q3+Q4 explicit Fase A (ast-grep) + Fase B (Read) split per question — halt-loop has deterministic methods, not vibes

## Next action

Per cycle-discover.md chain: verdict SHIPPABLE → ready for `/discover-execute r4-api-documents-ingest-at-scale` in fresh session (per halt-loop budget; ~20h research total per Coverage Matrix). Prerequisites already executed (6 clones + allowlist seed; see plan § Prerequisites checklist).

## Smell hits (NOT blocking; FYI for prose polish)

| Category | Count | Penalty |
|---|---|---|
| weak_imperatives | 5 | -3 each = -15 |
| subjective_adjectives | 4 | -2 each = -8 |
| vague_pronouns | 2 | -2 each = -4 |
| **Total smell penalty** | 11 hits | **-27** |

Acceptable under SHIPPABLE band. Optional polish if user wants ≥ 95 on `structural_risk` dimension: replace inline `should` / `must` qualifiers (weak imperatives → MUST/SHALL); replace `easy` / `simple` / `clean` (subjective); replace `it` / `this` standalone references (vague pronouns).
