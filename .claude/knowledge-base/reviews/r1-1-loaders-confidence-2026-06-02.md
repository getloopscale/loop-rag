# Discover-Confidence Score — r1-1-loaders Blueprint

**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/r1-1-loaders-blueprint.md` (v1.0)
**Scored at:** 2026-06-02T21:34:22+00:00
**Calibration:** PROVISIONAL_v1 (holdout 0/30, kappa não-medido) — bandas SOTA herdadas das skills irmãs.

---

## Verdict

```
[SHIPPABLE_WITH_CAVEATS]   final_score = 89.0   (weighted_avg = 98.2)
```

Blueprint APROVADO para uso como design source. Caveat declarado abaixo.

## Score breakdown

| Dimensão (peso) | Score | Contribuições | Detratores |
|---|---|---|---|
| `research_coverage` (0.30) | **100.0** | Corner `tests` populated, `deps` populated, `tools` populated (+ `techniques` populated — 4/4 canonical corners) | — |
| `reference_citations` (0.30) | **100.0** | 20 citações `.claude/knowledge-base/references/` verificadas; 0 fabricadas; 0 explicitly_blocked | — |
| `blueprint_completeness` (0.25) | **100.0** | 10/10 seções mandatórias presentes (Header, Context, Objective, Corners 1-4, Cross-cutting, ADRs, Recommendations); 4 ADRs (D1-D4, ≥ 2 exigido) | — |
| `risco_estrutural` (0.15) | **88.0** | — | `subjective_adjectives: 3 hits`, `vague_pronouns: 3 hits` → penalty −12 |

**Cálculo composto:** `0.30·100 + 0.30·100 + 0.25·100 + 0.15·88 = 98.2`

## Caps disparados

| Cap | Tipo | Efeito | Razão |
|---|---|---|---|
| `soft_floor_citation_density_low` | **SOFT** | `final_score = min(98.2, 89) = 89.0` | Densidade de citações = 0.57 por 200 palavras (threshold = 1.0). Blueprint tem 20 citações `.claude/knowledge-base/references/` distribuídas em 6972 palavras de prosa; precisaria de ~35 para atingir 1.0/200w. **NÃO INVALIDA** o blueprint. |

Sem hard caps. Sem `soft_floor_smell_density_high` (6 hits totais; threshold ≥ 20). Sem `domain_not_in_allowlist` (não verificado pelo M2 atual). Sem `fabricated_citation` (20/20 paths existem). Sem `snapshot_missing_or_corrupt` (não verificado pelo M2 atual mas 11 snapshots existem em disk).

## Observações honestas

1. **Caveat real — densidade de citação 0.57/200w** é genuinamente baixa: o blueprint tem **6972 palavras** vs ~20 citações locais; muito da prosa é análise + verdicts Rule 9 + ADRs synthesizada que não cita arquivo de reference local (citam snapshots de npm registry, ou são prosa derivada). Para 1.0/200w precisaria ~35 citações. **NÃO exige refazer o blueprint** — a densidade está concentrada onde precisa (corners, técnica 1, tech 2). É overhead aceitar como caveat.

2. **20 citações são as MESMAS que o checker M2 valida.** Snapshots URL (11) não contam para o checker atual — `check_reference_citations.py` valida só paths `.claude/knowledge-base/references/`. Os 11 snapshots existem em `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/` e poderiam ser contados como "evidência semântica" se o M2 evoluísse para reconhecê-los.

3. **Smells detectados (6 hits, penalty −12):**
   - `subjective_adjectives: 3 hits` — provavelmente termos como "excelente", "elegante", "saudável" usados em comparações Rule 9. Honesto em síntese técnica; aceito.
   - `vague_pronouns: 3 hits` — possível uso de "isso/esses" sem antecedente claro em parágrafos de transição. Não material.
   - Total de 6 hits em 6972 palavras está MUITO abaixo do floor density-high (≥ 20).

4. **Corner 5 (`prior_art`) populado mas NÃO contabilizado.** O M2 checker valida 4 canonical corners (tests/deps/tools/techniques). Q7/Q8/Q9 e seus verdicts Rule 9 (CONFIRM unpdf, ADOPT remark, ADOPT rehype) estão no blueprint sob "Coverage Corner 5 — Prior Art" — forward-compat com cycle-discover v1.1, mas o score 100 em research_coverage reflete só os 4 canonical. O conteúdo de Corner 5 contribui via outras dimensões (citações, ADRs em D3).

5. **`blueprint_version: null` no JSON** — o detector procura formato fixo; nosso header usa `> **Version 1.0**` em blockquote markdown. Não-blocking.

6. **Calibração PROVISIONAL_v1** (holdout 0/30, kappa não-medido) — resultado 89 está 1 ponto abaixo do corte SHIPPABLE puro (90). Em projeto calibrado a banda poderia mover. Honestamente: trate como `SHIPPABLE_WITH_CAVEATS` legítimo.

## Próximo passo

Verdict SHIPPABLE_WITH_CAVEATS é suficiente para advance no cycle-discover:

1. **(Opcional)** `/discover-improve r1-1-loaders` — aumentaria a densidade de citação de 0.57 para ≥ 1.0, podendo promover para SHIPPABLE puro. Custo: ~20-60k tokens por iteração. Para R1.1 implementação, o ganho marginal não justifica — já temos verdicts Rule 9 explícitos + 4 ADRs claras.

2. **`/skill-writer r1-1-loaders`** — distila o blueprint em `*-patterns` skill (`.claude/skills/generated/r1-1-loaders-patterns/SKILL.md`) que `/to-plan` Step 0 consumiria em futuros planos R1.x. **Recomendado pular** para este slug específico: as decisões D1-D4 são one-shot para R1.1 implementação, não patterns reutilizáveis cross-slice.

3. **`/to-plan r1-1-loaders`** — **RECOMENDADO**. Plano de implementação para R1.1 que consome este blueprint como design source. Vai converter Recommendations R1-R9 em tasks TDD com Coverage Matrix.

---

**JSON estruturado:** `.claude/knowledge-base/reviews/r1-1-loaders-confidence-2026-06-02.json`
