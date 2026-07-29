---
slug: v9-m10-eval-harness-measurable
milestone_id: M10
date: 2026-07-29
verdict: NEEDS_FIXES
---

# Review — M10: harness de eval que realmente mede

**Verdict: `NEEDS_FIXES`.** Não `READY_TO_MERGE`.

O milestone entregou metade do DoD com qualidade verificável, e **dois bullets não foram
implementados**. Declarar `READY_TO_MERGE` aqui seria cometer exatamente o defeito que este
milestone existe para corrigir: afirmar uma entrega que a evidência não sustenta. A #183 é sobre
um `[x]` que dizia *"proven against real pgvector"* sem prova reprodutível; fechar o M10 do mesmo
jeito seria trocar um número errado por outro.

## Gates BLOCKER — todos passam

| Gate | Estado |
|---|---|
| Testes verdes na branch | **2811/2811**, 309 arquivos, 4 lanes |
| Branch não é `main` | `workspace` |
| `Co-Authored-By` em algum commit | 0 |
| Segredos novos commitados | 0 |
| CHANGELOG atualizado | sim |
| `/code-quality` | `PASS_WITH_CAVEATS` (HARD 0, SOFT_CAP 0) |

## Cross-validation — DoD do M10, bullet a bullet

| # | DoD (ROADMAP-v9) | Estado | Evidência |
|---|---|---|---|
| 1 | Golden set auto-contido `(corpus, queries, qrels)`, **harness ingere o próprio corpus**, nenhum gold em template | **PARCIAL** | Contrato + validação (`dataset.ts`), carregador (`dataset-loader.ts`) e golden set real (45 docs, 24 queries, 2 casos negativos) entregues e testados. **`ingestCorpus` não existe** — 0 implementações. |
| 2 | Tier de juiz sobre o provider seam existente, sem dependência nova | **COMPLETO** | `gradeAnswerRelevance` + `gradeCorrectness` no contrato `Grader`, opcionais, 12 testes. Zero dependência nova. |
| 3 | `baselines/eval-baseline.json` commitado a partir de execução real | **NÃO FEITO** | Arquivo ausente. |
| 4 | `eval.yml` sai de `.reference` e vira gate | **COMPLETO** | Ativo, dois jobs, `actionlint` limpo, 6 testes de contrato travando a separação. |
| 5 | Texto do M0/M1 de `ROADMAP-v3.md` corrigido (#183) | **COMPLETO** | 2 correções aplicadas, com a medição que as justifica. |
| 6 | Wiring triad: runner no CI, integração contra pgvector, métrica de runtime | **PARCIAL** | CI: sim. `run-live.ts` **não usa** `loadGoldenSet` (0 referências) — o carregador existe e nada o chama no runner. Sem teste de integração contra pgvector real. |

**Cobertura: 3 completos, 2 parciais, 1 não feito.**

## O que falta, concretamente

1. **`ingestCorpus(pool, corpus, datasetId)`** — a metade suja da T1.2. Sem ela o corpus não chega
   ao banco, e "o harness ingere o próprio corpus" continua sendo desenho, não código. O contrato
   já está decidido (id determinístico `eval:{dataset}:{corpusId}` + `ON CONFLICT DO NOTHING` +
   coleção própria) e testado no que é puro; falta a escrita.
2. **Ligar `run-live.ts` ao carregador e ao Grader** (T3.1). Hoje o runner ainda consome o corpus
   antigo e não injeta juiz. É wiring, não lógica nova — mas sem ele os módulos novos não têm
   chamador de produção, o que é a definição de código órfão.
3. **Gerar e commitar o baseline** (T3.2, segunda metade). Depende de (1) e (2): um baseline só
   vale se vier de execução real.

## Achados de qualidade (nenhum BLOCKER)

**F1 — MÉDIO — `comparePerCase` não tem chamador de produção.** O módulo está completo e testado
(7 testes), mas nada o invoca fora dos testes. Isso é o pilar (a) do wiring triad em falta, e é
consequência direta de (2) acima. Não é código morto por desenho — é código à espera do wiring
que a T3.1 traria.

**F2 — BAIXO — `d2_symbol_fab` reporta 331 achados TypeScript não-verificáveis.** É lacuna do
detector, não fabricação: `severity_counts.HARD = 0`. Fica registrado para não ser lido como
"auditado e limpo" — a auditoria de símbolos TS deste repositório é, hoje, inconclusiva por
ferramenta.

**F3 — INFO — o golden set é sobre a nossa própria documentação.** Declarado como escolha na
Unresolved Question 1 do plano, com o viés reconhecido no risco R4. O M11 traz nfcorpus
justamente para dar comparabilidade externa. Registrado para que ninguém leia o `recall@k` deste
corpus como medida de qualidade geral do recuperador.

## Nota de método, declarada

Este review **não** disparou os 5–7 agentes especialistas em paralelo que o `cycle-review.md`
descreve. A cross-validation acima foi feita por verificação mecânica direta (existência de
símbolo, contagem de referência, execução de suíte) e é reprodutível pelos comandos citados. A
divergência está registrada em vez de omitida: um review de um agente só tem menos ângulos que
sete, e isso é uma limitação real desta execução, não um detalhe.

## Recomendação

Retomar em `/implement v9-m10-eval-harness-measurable` pelas três lacunas acima, nessa ordem —
elas são sequencialmente dependentes. O plano permanece atestado
(`1a983e594d4381110930c1f2f81fbe0f73ed1ac5c78a0147ec35476900b1ea04`) e as tasks restantes já têm
TDD e critérios escritos.

**`/release` NÃO deve rodar.** A pré-condição de `cycle-release.md` é verdict `READY_TO_MERGE`, e
este é `NEEDS_FIXES`.
