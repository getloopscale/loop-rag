# /discover-plan-confidence — r1-3-embedders (v1.1 absorbed)

**Plan:** `.claude/knowledge-base/discoveries/plans/r1-3-embedders-plan.md` v1.1
**Scored at:** 2026-06-03 (re-score after v1.0 → v1.1 absorption)

## Verdict

**SHIPPABLE_WITH_CAVEATS** — final score **89/100** (mesma banda do v1.0 mas com 6 edge cases absorbed)

## Dimensions

| Dimension | Weight | v1.0 (initial) | v1.0 (post fabrication fix) | **v1.1 (this)** |
|---|---|---|---|---|
| research_coverage | 0.30 | 100 | 100 | **100** |
| reference_citations | 0.30 | 92.9 (1 fab) | 100 (14/14) | **100 (15/15)** — supavec upload-* paths added |
| plan_completeness | 0.25 | 100 | 100 | **100** |
| risco_estrutural | 0.15 | 88 | 88 | **79** (more prose from EC absorption = more smells) |
| **weighted_avg** | — | 96.1 | 98.2 | **96.8** |
| **final_score_after_caps** | — | 49 (INVALID) | 89 | **89** |
| **Hard caps** | — | `fabricated_citation` | 0 | **0** |
| **Soft caps** | — | density 0.62 | density 0.62 | **density 0.56** |

## What was absorbed (6 ECs)

### MUST FIX absorbed (3)

| EC | Q | Change |
|---|---|---|
| EC-1 | Q1/Q3/Q5 | supavec In-Scope expanded to include `controllers/upload-file.ts` + `upload-text.ts` (document batch embed at ingestion); time budget 1h → 1.5h. Total budget 6h → 6.5h. |
| EC-2 | Q5 | Expected answer captura `_get_dimensions()` (linha 88) + `_get_embedding_kwargs()` (linha 96) — Matryoshka dimension parameter (256/512/1024/1536) usage. R0.2 schema cross-cut. |
| EC-3 | Q7 | 5 candidatos npm explícitos por nome: `ai`, `@ai-sdk/openai`, `@langchain/openai`, `openai`, `openai-edge`. Method explicit (5 candidatos) em vez de "ai-sdk Vercel" vago. |

### SHOULD TEST absorbed (3 halt-loop checkpoints)

| EC | Q | Checkpoint added |
|---|---|---|
| EC-4 | Q6 | litellm.py SKIM hard-cap 30 min; abort with class signature only if exceeded. |
| EC-5 | Q8 | @xenova/transformers vs @huggingface/transformers transition verification (deprecation, model API, Node 20 engines). |
| EC-6 | Q5 | tiktoken model-to-encoding mapping (`text-embedding-3-small` → `cl100k_base` confirm/refute). |

### DOCUMENT absorbed (2)

EC-7 (schema 1536 vs local 384 tension) e EC-8 (Q1 reuse R1.2 cache) ficam como "risk-accepted" — Q1 implicit cache via expected answer reuse; EC-7 surfaced para `/to-plan` downstream ADR rationale.

## Caps disparados (v1.1)

| Cap | Tipo | Stable ID | Razão |
|---|---|---|---|
| Citation density low | SOFT FLOOR (cap 89) | `soft_floor_citation_density_low` | 0.56 citações / 200 palavras (threshold < 1.0). 15 paths verificados em texto agora mais denso pós-absorção. Esperado — pattern consistente com R1.2 (0.39) e R1.1. |

Zero HARD CAPS. 0 fabricated paths. Plan estruturalmente sólido.

## Decisão

Per `cycle-discover.md § Soft gates`: verdict ≥ SHIPPABLE_WITH_CAVEATS (70-89 band) → **plano apto para `/discover-execute r1-3-embedders`**.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-3-embedders-discover-plan-confidence-2026-06-03.json`
- MD (este): `.claude/knowledge-base/reviews/r1-3-embedders-discover-plan-confidence-2026-06-03.md`
- Plan v1.1 (absorbed): `.claude/knowledge-base/discoveries/plans/r1-3-embedders-plan.md`
- Edge-case companion: `.claude/knowledge-base/reviews/r1-3-embedders-edge-cases-2026-06-03.md` (8 ECs — TODOS absorvidos em v1.1)
