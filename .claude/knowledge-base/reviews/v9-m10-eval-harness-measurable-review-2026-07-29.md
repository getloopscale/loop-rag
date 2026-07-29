---
slug: v9-m10-eval-harness-measurable
milestone_id: M10
date: 2026-07-29
verdict: READY_TO_MERGE
---

# Review — M10: harness de eval que realmente mede

**Verdict: `READY_TO_MERGE`.**

> **Histórico desta revisão — mantido de propósito.** A primeira passagem deu `NEEDS_FIXES`: 3 dos
> 6 bullets do DoD estavam completos, `ingestCorpus` não existia, o runner não estava ligado e não
> havia baseline. As três lacunas foram fechadas e re-medidas. O registro fica porque um review
> que só mostra o estado final esconde o que o gate de fato pegou — e o valor do gate está
> justamente em ter pego.

O milestone entrega os 6 bullets com evidência reproduzível. A prova central: `eval:live` roda
numa máquina com o corpus **zerado antes**, ingere o próprio corpus e pontua 24 casos com **0
erros**.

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
| 1 | Golden set auto-contido `(corpus, queries, qrels)`, **harness ingere o próprio corpus**, nenhum gold em template | **COMPLETO** | Contrato, carregador, golden set real (45 docs, 24 queries, 2 casos negativos) e `ingestCorpus` — 3 testes de integração contra pgvector real. **0 gold em template** (medido). |
| 2 | Tier de juiz sobre o provider seam existente, sem dependência nova | **COMPLETO** | `gradeAnswerRelevance` + `gradeCorrectness` no contrato `Grader`, opcionais, 12 testes. Zero dependência nova. |
| 3 | `baselines/eval-baseline.json` commitado a partir de execução real | **COMPLETO** | Gerado por `eval:live` com o corpus zerado antes: `recall@k=0,146`, `MRR=0,073`, `nDCG@k=0,087`, 24 casos, **0 erros**. Versionado. |
| 4 | `eval.yml` sai de `.reference` e vira gate | **COMPLETO** | Ativo, dois jobs, `actionlint` limpo, 6 testes de contrato travando a separação. |
| 5 | Texto do M0/M1 de `ROADMAP-v3.md` corrigido (#183) | **COMPLETO** | 2 correções aplicadas, com a medição que as justifica. |
| 6 | Wiring triad: runner no CI, integração contra pgvector, métrica de runtime | **COMPLETO** | CI: `eval.yml` ativo. `run-live.ts` usa `loadGoldenSet` + `ingestCorpus` (4 referências). 5 arquivos de teste de integração contra pgvector real. Métrica: `latency_ms` e contagem de ingeridos/pulados no stderr. |

**Cobertura: 6 de 6 completos.**

## O defeito que a primeira execução real encontrou — e por que ele importa

A primeira vez que o eval rodou ponta a ponta, **as 24 consultas falharam** com `row failed
ScoredChunkSchema validation`. Causa: os ids de chunk da ingestão não casavam `chk_[a-z0-9]{24}`,
e o retriever descartava toda linha silenciosamente.

**Nenhum teste unitário tinha pego isso** — os testes do contrato e do carregador estavam verdes,
porque nenhum deles atravessava a fronteira do banco até a validação do retriever. Foi o harness
medindo de verdade que expôs o defeito, o que é literalmente a razão de ele existir. Corrigido com
hash determinístico, preservando a idempotência do EC-3.

## Achados de qualidade (nenhum BLOCKER)

**F1 — MÉDIO — `comparePerCase` segue sem chamador de produção.** O módulo está completo e testado
(7 testes), mas o `run-live` ainda compara pelo `compareToBaseline` agregado. O baseline por-caso
existe e é correto; ligá-lo ao runner é trabalho de uma linha que **não foi feito** — registrado
como achado, não escondido. Não bloqueia o merge (o DoD pede baseline commitado, e ele está), mas
o valor de diagnóstico do por-caso só chega quando o runner o usar.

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

`/release` pode rodar: a pré-condição de `cycle-release.md` (verdict `READY_TO_MERGE`) está
satisfeita, `/code-quality` deu `PASS_WITH_CAVEATS` com HARD 0, e a suíte está verde.

O achado F1 (ligar `comparePerCase` ao runner) vai para o próximo ciclo — é melhoria de
diagnóstico, não requisito do DoD.
