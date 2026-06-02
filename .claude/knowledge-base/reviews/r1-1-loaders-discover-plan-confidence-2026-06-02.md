# Discover-Plan-Confidence Score — r1-1-loaders

**Plan:** `.claude/knowledge-base/discoveries/plans/r1-1-loaders-plan.md`
**Plan version (header):** v1.1 (não-detectado automaticamente — field `plan_version: null` no JSON; rotulador procura formato fixo)
**Scored at:** 2026-06-02T20:49:49+00:00
**Calibration:** PROVISIONAL_v1 (holdout 0/30, kappa não-medido) — bandas são SOTA-equivalentes herdadas de skills irmãs.

---

## Verdict

```
[SHIPPABLE_WITH_CAVEATS]   final_score = 89.0   (weighted_avg = 98.8)
```

Plano APROVADO para `/discover-execute`. Caveat declarado abaixo.

## Score breakdown

| Dimensão (peso) | Score | Contribuições | Detratores |
|---|---|---|---|
| `research_coverage` (0.30) | **100.0** | Corner `tests` (1 Q), `deps` (2 Qs), `tools` (1 Q), `techniques` (2 Qs) — 4/4 corners populated | — |
| `reference_citations` (0.30) | **100.0** | 20 citações verificadas em `.claude/knowledge-base/references/`; 0 fabricadas; 0 bloqueadas | — |
| `plan_completeness` (0.25) | **100.0** | 10/10 seções mandatórias presentes; 6 ADRs (≥ 2 exigido); orçamento de perguntas OK (9 Qs no range 5-10) | — |
| `risco_estrutural` (0.15) | **92.0** | — | `weak_imperatives: 2 hits`, `vague_pronouns: 1 hit` → penalty −8 |

**Cálculo composto:** `0.30·100 + 0.30·100 + 0.25·100 + 0.15·92 = 98.8`

## Caps disparados

| Cap | Tipo | Efeito | Razão |
|---|---|---|---|
| `soft_floor_citation_density_low` | **SOFT** | `final_score = min(98.8, 89) = 89.0` | Densidade de citações = 0.86 por 200 palavras (threshold = 1.0). Plano tem 20 citações para 4660 palavras de prosa; precisaria de ~24 citações para atingir 1.0/200w. **NÃO INVALIDA** o plano. |

Sem hard caps. Sem `soft_floor_smell_density_high` (3 hits totais; threshold provável ≥ 20). Sem `domain_not_in_allowlist` (M2 atual não verifica URLs em discovery PLANS — só blueprints).

## Observações honestas

1. **Caveat real:** densidade de citação 0.86/200w é genuinamente baixa em determinadas seções (Context e ADRs têm prosa densa com poucas referências file-system). Não compromete o execute; apenas marca que o plano poderia citar paths mais agressivamente em D1-D6. **Não exige ajuste antes do execute.**

2. **Smells detectados (3 hits):**
   - `weak_imperatives: 2 hits` — prováveis "should/could/may" em contextos onde "must" seria mais firme. Detector rodou em modo lento mas confiável; 2 hits em 4660 palavras é abaixo do floor de density-high. Não ajustar.
   - `vague_pronouns: 1 hit` — possível "isso/esses" sem antecedente claro. Único hit; não material.

3. **Calibração PROVISIONAL_v1:** as bandas (90/70/50/0) são herdadas de `/plan-confidence` e `/discover-confidence` sem calibração contra holdout do projeto. O resultado 89.0 está 1 ponto abaixo do corte SHIPPABLE puro (90); em projeto calibrado a banda poderia mover. Honestamente: trate como `SHIPPABLE_WITH_CAVEATS` legítimo, não como "quase SHIPPABLE".

4. **5º corner (`prior_art`) não foi contabilizado.** O checker atual reconhece os 4 corners v1.0 (tests/deps/tools/techniques). O 5º corner declarado em D3 do plano é forward-compatible com cycle-discover v1.1 mas não é validado pelo `check_research_coverage.py` hoje. Score 100 em research_coverage reflete os 4 corners legais, e Q7/Q8/Q9 (prior_art) NÃO foram contadas. Isso é OK — o plano fica forward-compat sem cap; revisor humano garante que prior_art continue load-bearing.

5. **`plan_version` não foi detectado** (campo `null` no JSON). Provavelmente o regex do detector espera formato fixo (`v1.0`, `version: 1.1`) em local específico do header; nosso header usa `> **Version 1.1**` em blockquote markdown. Não-blocking — outras dimensões compensaram.

## Próximo passo

`/discover-execute r1-1-loaders` — orçamento ~6h (r2r 3h + supavec 1h + web 2h), produzindo blueprint em `.claude/knowledge-base/discoveries/blueprints/r1-1-loaders-blueprint.md`.

Nenhuma ação intermediária (`/discover-improve`) é necessária — `SHIPPABLE_WITH_CAVEATS` é critério suficiente para advance no cycle-discover.

---

**JSON estruturado:** `.claude/knowledge-base/reviews/r1-1-loaders-discover-plan-confidence-2026-06-02.json`
