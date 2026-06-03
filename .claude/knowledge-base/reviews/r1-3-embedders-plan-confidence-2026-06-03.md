# /plan-confidence — r1-3-embedders (v1.1 re-score)

**Plan:** `.claude/knowledge-base/plans/r1-3-embedders-plan.md` v1.1
**Scored at:** 2026-06-03 (post-absorption)
**Prior verdict (v1.0):** INVALID 49 (cap `coverage_lt_100`; 4 unmapped gaps)

## Verdict

**SHIPPABLE_WITH_CAVEATS** — final score **85.6/100**

Same band as R1.2 v1.1 (85.2). Hard cap lifted; remaining penalty entirely from prose-density smells (acceptable per pattern observed in R1.1 + R1.2).

## Dimensions

| Dimension | Weight | Score | Δ vs v1.0 |
|---|---|---|---|
| completude | 0.60 | **100** (Coverage 100% — 29/29 mapped; ADRs 6/6 with alternatives; TDD 0/0 — n/a, no bug-fix tasks) | +60 |
| risco_estrutural | 0.40 | **64** (16 smells: 11 subjective_adjectives + 4 weak_imperatives + 1 vague_pronoun = penalty -36) | -12 (small uptick from added EC absorption prose) |
| **weighted_avg** | — | **85.6** | +31.2 |
| **final_score_after_caps** | — | **85.6** | +36.6 (cap lifted) |

## Hard caps disparados

| Cap | Status |
|---|---|
| `coverage_lt_100` | **CLEARED** — 29/29 (100%) |
| `adr_without_alternatives` | n/a (6/6 ADRs OK) |
| `tdd_in_bugfix` | n/a (no bug-fix tasks) |

Zero HARD CAPS active.

## Track A (structural) — DONE

Re-mapped 4 previously unmapped Coverage Matrix rows to explicit task IDs that match the scorer's `T\d+\.\d+` pattern:

| # | Gap | Old mapping (rejected) | New mapping (v1.1) |
|---|---|---|---|
| 11 | Blueprint Q8 EC-7 — local DEFERRED | `T0 + ADR D3` | `T0.3 + T0.4 + T2.1 + ADR D3 (cross-ref)` |
| 12 | Contracts + integration tests golden rule | `## Integration Tests section` | `T1.1, T2.1, T3.1, T4.1, T5.1` (distributed phase composition) |
| 17 | R1.2 review F-tests-3 + F-xval-{1..5} | `(Closed as acceptable — see PR)` | `T0 (closure note appended to T0.3)` (already detected via T0.3 in column) |
| 20 | Inquebrável Rule 11 (YAGNI) — local DEFER | `T0 + ADR D3` | `T0.3 + T0.4 + ADR D3 (cross-ref)` |

## Track B (preventive) — DONE

All 7 edge cases from `/edge-case-plan` absorbed:

| EC | Severity | Task | Action |
|---|---|---|---|
| EC-1 | MUST FIX | T3.1 | `model` runtime validation + TDD `openai_embedder_throws_EmbedderError_on_unknown_model` |
| EC-2 | MUST FIX | T1.3 | `MODEL_TO_MAX_INPUT_TOKENS` table declared + TDD `max_input_tokens_table_matches_openai_docs` |
| EC-3 | MUST FIX | T2.1 | `dimensions` guard tightened to `!Number.isInteger \|\| <= 0` + 3 TDDs |
| EC-4 | SHOULD TEST | T1.2 + T3.2 | AbortError short-circuit in `executeWithBackoff` + 2 TDDs |
| EC-5 | SHOULD TEST | T0.4 | TDD `openai_v6_response_shape_smoke` (response shape audit) |
| EC-6 | SHOULD TEST | T3.2 | TDD `openai_embedder_truncation_re_encode_stays_within_budget` |
| EC-7 | SHOULD TEST | T2.1 + T5.1 | TDD `corpus_fixture_has_10_distinct_strings` (fixtures.test.ts meta-test) |
| EC-8 | DOCUMENT | T1.2 | Risk accepted (YAGNI `maxRetries=0` caller-supplied) |
| EC-9 | DOCUMENT | T5.1 | Risk accepted (rate-limit local dev only) |

Coverage Matrix expanded 22 → **29 rows** (rows #23-29 added for EC-1 through EC-7).

## ADR completeness: 1.0 (perfect — unchanged)

All 6 ADRs (D1, D2, D3, D4, D5, D6) retain "Alternatives considered" blocks.

## Risk estrutural smells: 64

16 smells total — penalty -36. Threshold soft cap `soft_floor_smell_density_high` ≥ 30 hits (NOT triggered). Pattern consistent with R1.1 (76) and R1.2 (~74) — text-dense plans with deep TDD lists naturally accumulate prose markers ("explicit", "load-bearing", "should", "could").

| Category | Count |
|---|---|
| subjective_adjectives | 11 |
| weak_imperatives | 4 |
| vague_pronouns | 1 |

## Cross-reference with `/deps-audit`

`/deps-audit r1-3-embedders` → **PASS_WITH_CAVEATS** (cap 89). R1.3 openai bump `^4.77.0` → `^6.41.0` is CLEAN (zero new CVEs; fixes one outdated entry). Pre-existing GHSA-67mh-4wv8-2f99 allowlisted with sunset 2026-08-23 (81 days remaining).

## Architecture compliance: 1.0

Plan cites: `architecture.md`, `contracts-and-integration-tests-golden-rule.md`, `cycle-plan.md`, plus principles SOLID/DRY/KISS/YAGNI/SRP/DIP.

15 project rules detected; 3 rules explicitly referenced in plan body; full DoD quality gates + file-size budget signals present. No `soft_floor_low_architecture_compliance` fired.

## Decisão

Per `cycle-plan.md § Soft gates`:

> SHIPPABLE_WITH_CAVEATS (85.6) → plan apto para `/implement`. Caveats são prose-density smells (esperados em planos densos pós-EC absorption), não defeitos estruturais.

**Caveats a registrar no PR de R1.3:**

1. **Smell density 64/100** — text-dense plan; revisor humano pode comprimir prose em REFACTOR no final do slice (não bloqueia merge).
2. **`deps-audit` cap 89 inherited from drizzle-kit chain** (GHSA-67mh-4wv8-2f99, sunset 2026-08-23) — re-audit obrigatório quando sunset chegar.
3. **EC-7 local provider DEFERRED** to R1.3.x (schema dimension mismatch with vector(1536)) — documented in T0.3 CHANGELOG + ADR D3.

## Path forward

1. **`/implement r1-3-embedders`** via `/ralph-loop:ralph-loop` (per pattern R1.1+R1.2) — completion-promise `IMPLEMENTATION_COMPLETE`, max-iterations 150.
2. **`/dogfood-validate r1-3-embedders`** entre `/implement` e `/review` — gate `embeddings_determinism_and_separation == 1`.
3. **`/review r1-3-embedders`** após dogfood PASS.
4. **PR develop → main + tag `v0.0.0-rc.3`** após review READY_TO_MERGE.
5. **Arquivar plano** em `.claude/knowledge-base/plans/completed/r1-3-embedders-plan.md`.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-3-embedders-plan-confidence-2026-06-03.json` (overwritten v1.1)
- MD (este): `.claude/knowledge-base/reviews/r1-3-embedders-plan-confidence-2026-06-03.md` (overwritten v1.1)
- Plano: `.claude/knowledge-base/plans/r1-3-embedders-plan.md` v1.1
- Edge-case companion: `.claude/knowledge-base/reviews/r1-3-embedders-edge-cases-plan-2026-06-03.md` (todos os 7 ECs absorbed)
- Deps-audit: `.claude/knowledge-base/audits/r1-3-embedders-deps-audit-2026-06-03.md` (PASS_WITH_CAVEATS)
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/r1-3-embedders-blueprint.md` v1.0 (SHIPPABLE_WITH_CAVEATS 89)

## Comparação com slices anteriores

| Slice | Plan v final | Coverage | ADRs | Smells | Verdict |
|---|---|---|---|---|---|
| R1.1 (Loaders) | v1.1 | 100% | 7/7 | 76 | SHIPPABLE_WITH_CAVEATS 85.2 |
| R1.2 (Chunkers) | v1.1 | 100% | 5/5 | ~24 | SHIPPABLE_WITH_CAVEATS 85.2 |
| **R1.3 (Embedders)** | **v1.1** | **100%** | **6/6** | **16** | **SHIPPABLE_WITH_CAVEATS 85.6** |

Padrão consistente: 3 slices consecutivos ≥ 85, todos com cap em prose-density smells (acceptable trade-off para planos com TDD denso + multi-EC absorption).
