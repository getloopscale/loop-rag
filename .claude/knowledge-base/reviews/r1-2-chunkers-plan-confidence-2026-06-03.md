# /plan-confidence — r1-2-chunkers (v1.1 absorbed)

**Plan:** `.claude/knowledge-base/plans/r1-2-chunkers-plan.md` v1.1
**Scored at:** 2026-06-03 (re-score after v1.0 → v1.1 absorption)

## Verdict

**SHIPPABLE_WITH_CAVEATS** — final score **84/100** (was INVALID 49 em v1.0)

## Dimensions

| Dimension | Weight | v1.0 score | **v1.1 score** | Delta |
|---|---|---|---|---|
| completude | 0.60 | 26.67 | **100** | +73.3 |
| risco_estrutural | 0.40 | 85 | **60** | -25 (more prose = more smell hits) |
| architecture_compliance | (sub-report) | 1.0 | 1.0 | unchanged |
| **weighted_avg** | — | 50 | **84** | +34 |
| **final_score_after_caps** | — | 49 | **84** | +35 |

## Hard caps

**0 hard caps disparados** (was 2 em v1.0). Resolved:
- ✅ `coverage_lt_100` — Coverage Matrix agora 29/29 (100%); gaps #6, #13, #19 + 10 novos gaps (EC-1 a EC-9) mapeados.
- ✅ `adr_without_alternatives` — Todos os 7 ADRs (D1, D2, D3, D4, D5, D6, D7) agora têm bloco "Alternatives considered" formal.

## What was absorbed

### Coverage Matrix mappings (3 fix, v1.0 → v1.1)
- #6 (langchain REJECT) → **T0.4**
- #13 (contracts golden rule) → **T0.1, T2.1, T3.1, T4.1, T5.1** (distribuído)
- #19 (Rule 9) → **T1.2**

### ADR "Alternatives considered" blocks added (4 fix)
- D3 (Tokenizer DIP), D4 (ChunkedFragment), D5 (drop umbrella), D6 (lifecycle)

### NEW ADR added
- **D7** — chunkSize/chunkOverlap defaults tuning (256/32). EC-1 absorption.

### Edge-case fixes absorbed
- **EC-1 MUST FIX** — ADR D7 tunes defaults so gate math is reachable.
- **EC-2 MUST FIX** — `medium.md` fixture spec formal (≥5 H2 + ≥10 parágrafos + ~5kB).
- **EC-3 MUST FIX** — Gates per-chunker (Recursive 5-15, HeadingAware 3-20). Goal SMART + Dogfood Evolution atualizadas.
- **EC-4 MUST FIX** — RecursiveCharacterChunker throws ChunkerError em multi-sourceUri input.
- **EC-5 SHOULD TEST** — T1.2 TDD `tiktoken_tokenizer_wasm_init_works_in_esm`.
- **EC-6 SHOULD TEST** — T2.1 TDD `oversized_chunk_with_atomic_flag` + Goal SMART `>= 0.99` (1% slack para `oversize_atomic` chunks).
- **EC-7 SHOULD TEST** — T1.2 TDD `dispose_during_concurrent_encode_safe`.
- **EC-8 SHOULD TEST** — T3.1 TDD `undefined_then_defined_path_separates_groups`.
- **EC-9 DOCUMENT** — T1.2 JSDoc consumer-bundler hazard nota.
- **EC-10 DOCUMENT** — sem mudança (já documentado em T2.1).

### Deps-audit
- Allowlist entries para GHSA-67mh-4wv8-2f99 já existentes (v0.1 cycle, sunset 2026-08-23). Sem ação adicional necessária.

## Caveats remanescentes

### Smells (penalty -16 from base 100)

| Category | Count | Penalty |
|---|---|---|
| weak_imperatives | 8 | -8 |
| subjective_adjectives | 6 | -6 |
| vague_pronouns | 2 | -2 |
| **Total** | **16** | **-16** |

Threshold para soft cap `soft_floor_smell_density_high` é **≥30 hits**. Estamos em 16 — **NÃO dispara**. Score 60 em risco_estrutural reflete a penalty linear. Reduzir requer Phase A polish do `/plan-improve` (opcional).

## Architecture compliance: 1.0

- 15 project rules detected (no fallback)
- Rules cited: `architecture.md`, `audit-trail-rotation.md`, `contracts-and-integration-tests-golden-rule.md`
- Principles cited: SRP, ISP, DIP, DRY, YAGNI, TDD
- DoD quality signals: ✅
- Size budget signal: ✅

## Decision

Per `cycle-plan.md § Soft gates`:
> "SHIPPABLE_WITH_CAVEATS — at most. /plan-improve runs; if no convergence, human reviews."

Verdict ≥ SHIPPABLE_WITH_CAVEATS (70-89 band) → **plano apto para `/implement r1-2-chunkers`**. Caveats:
- 16 smells leves (não bloqueante).
- Defaults D7 (256/32) precisarão validação empírica em T5.1 — se gate falhar, novo ADR + plan bump.
- CLAUDE.md "native binding" terminology fix será surface por T1.2 JSDoc — `/review` propõe edit OR human aplica no mesmo PR.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-2-chunkers-plan-confidence-2026-06-03.json` (v1.1 score)
- MD (este): `.claude/knowledge-base/reviews/r1-2-chunkers-plan-confidence-2026-06-03.md`
- Edge-case report: `.claude/knowledge-base/reviews/r1-2-chunkers-edge-cases-plan-2026-06-03.md` — 10 ECs (4 MUST FIX + 4 SHOULD TEST + 2 DOCUMENT) — TODOS absorvidos em v1.1
- Deps-audit: `.claude/knowledge-base/audits/r1-2-chunkers-deps-audit-2026-06-03.md` — pre-existing CVEs em devDep allowlistadas (sunset 2026-08-23)
- Plan v1.1 (absorbed): `.claude/knowledge-base/plans/r1-2-chunkers-plan.md`
