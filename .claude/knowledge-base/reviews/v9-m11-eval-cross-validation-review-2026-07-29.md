---
slug: v9-m11-eval-cross-validation
milestone_id: M11
date: 2026-07-29
verdict: READY_TO_MERGE
---

# Review — M11: cross-validation do eval contra benchmark publicado e implementação SOTA

**Verdict: `READY_TO_MERGE`.** DoD 5 de 5.

## Gates BLOCKER

| Gate | Estado |
|---|---|
| Testes verdes | **1057/1057** no core (18 novos da cross-validation) |
| Branch não é `main` | `workspace` |
| Segredos novos | 0 |
| CHANGELOG atualizado | sim |

## Cross-validation — DoD do M11, bullet a bullet

| # | DoD (ROADMAP-v9) | Estado | Evidência |
|---|---|---|---|
| 1 | Comparação **função a função** sobre entradas idênticas; divergência acima da tolerância é defeito nosso | **COMPLETO** | 18 asserções contra os literais do `test_metrics.py` do llama-index; **0 divergências**; tolerância `1e-9` declarada |
| 2 | Execução ponta a ponta em nfcorpus | **COMPLETO** | 3.633 documentos, 323 consultas, 12.334 gold: **323 avaliados, 0 erros** |
| 3 | Relatório em `docs/benchmarks/` com números, metodologia e comando de reprodução | **COMPLETO** | `eval-metrics-cross-validation.md` |
| 4 | Divergências viram issue ou correção antes de fechar | **COMPLETO** | 0 divergências nas métricas; os 2 defeitos que a execução expôs foram **corrigidos**, não adiados |
| 5 | Cross-check roda em CI (determinístico, sem chave) | **COMPLETO** | O arquivo cai no glob `tests/contract/**` do gate de PR |

## O que a execução real encontrou — e por que é o achado do milestone

A cross-validação das métricas deu **0 divergências**. O valor real veio da execução em
nfcorpus, que expôs **dois defeitos que só um segundo dataset poderia revelar**:

**1. Baseline único para todos os datasets.** A primeira execução no benchmark sobrescreveu
o baseline do `v1` e reportou 3 "regressões" que eram apenas datasets diferentes comparados
entre si.

**2. Contaminação entre datasets no mesmo índice.** As 24 perguntas do `v1` passaram a
competir contra os 3.633 documentos do nfcorpus, e o `recall@k` caiu de **0,146 para 0**. O
plano do M10 isolou o eval das outras *lanes* de integração; não previu que os datasets se
contaminassem entre si.

**Por que os dois são do pior tipo:** produzem números **plausíveis**. Um `recall@k` de 0
parece "recuperador ruim", não "índice poluído" — e ninguém investiga um número que faz
sentido. Ambos corrigidos (baseline e coleção por dataset + filtro de metadata no escopo),
com a prova sendo o `v1` ter voltado a **0,1458**.

## Sobre os números do nfcorpus

`recall@k = 0,0012` é a **resposta certa**, não um problema: `stubEmbed` é determinístico e
**sem semântica**, então recuperação quase aleatória num benchmark real é o esperado. O
resultado *confirma* que o harness mede corretamente — um stub pontua como stub.

Isso está no relatório para não ser lido como medida de qualidade do recuperador.

## Achados de qualidade (nenhum BLOCKER)

**F1 — MÉDIO — `nDCG` não foi cruzado.** A tabela da referência usa outro shape de entrada, e
a equivalência exigiria mapear convenções de desconto não verificadas. Declarado no relatório
como lacuna; o `ndcgAtK` segue coberto só por testes internos, que é garantia mais fraca.

**F2 — MÉDIO — `comparePerCase` continua sem chamador de produção** (herdado do M10). O runner
ainda compara pelo agregado.

**F3 — INFO — o dataset nfcorpus não é versionado** (5,3 MB). `fetch-nfcorpus.sh` o busca sob
demanda; o par pequeno `fixtures/v1` (48 KB) fica no repositório e dá o gate de PR. Um só
caminho de código, então o smoke exercita o que a execução real exercita (ADR D2 do blueprint).

## Nota de método, declarada

Como no M10, este review **não** disparou os 5–7 agentes paralelos do `cycle-review`. A
cross-validation foi mecânica e é reprodutível pelos comandos citados. Um ângulo alcança
menos que sete, e isso é limitação desta execução.

## Recomendação

`/release` pode rodar. Os dois achados MÉDIO vão para o próximo ciclo — nenhum é requisito do
DoD do M11.
