# Cross-validation das métricas de eval contra o llama-index

**Data:** 2026-07-29 · **Milestone:** M11 do `ROADMAP-v9.md` · **Veredito: nenhuma divergência.**

## A pergunta

O M10 fez o harness medir. Este trabalho responde a única coisa que ele não respondeu:
**os nossos números estão certos?**

Um harness pode medir de forma consistente e consistentemente errada, e nenhum teste
interno pegaria — porque todos comparariam a nossa implementação com a nossa expectativa.
Cross-validação existe para quebrar esse círculo.

## Método

Comparação **função a função sobre entradas idênticas**, contra os valores esperados que a
própria referência usa para validar as métricas dela.

A fonte é `.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py`
— uma tabela `@pytest.mark.parametrize` com literais como
`(["id1","id2","id3"], ["id3","id1","id2","id4"], 3/4)`. Esses literais são a verdade-base
**deles**; rodar as nossas funções sobre as mesmas entradas e exigir os mesmos números é a
cross-validação inteira.

**Por que isto não exige rodar Python.** A alternativa seria montar um sidecar Python, o que
traria variância de ambiente, de versão e de pipeline para dentro de uma comparação que
precisa ser determinística. Os literais eliminam essa variância: se um número divergir, o
defeito é **inequivocamente nosso**, porque a entrada é idêntica e o esperado veio de fora.

## Convenções declaradas ANTES de comparar

Divergência pode vir de convenção e não de defeito. As duas ficam escritas para que a
comparação teste a implementação, não a interpretação:

| Convenção | Referência | Nós | Como equivalemos |
|---|---|---|---|
| Corte `k` | não recebe `k`; opera sobre a lista inteira | recebe `k` | passamos `k = retrieved.length` |
| Granularidade | `HitRate`/`MRR` têm modo `use_granular` | `hitRateAtK` binário, `mrr` do primeiro acerto | comparamos com `use_granular=False`; o granular é coberto pelo `recallAtK` |

## Resultado

| Métrica nossa | Classe da referência | Casos | Divergências |
|---|---|---|---|
| `hitRateAtK` | `HitRate` | 2 | **0** |
| `mrr` | `MRR` | 4 | **0** |
| `precisionAtK` | `Precision` | 5 | **0** |
| `recallAtK` | `Recall` | 5 | **0** |

**18 asserções, 0 divergências**, com tolerância declarada de `1e-9`.

## Reprodução

```bash
pnpm --filter @usetheo/rag exec vitest run \
  --config vitest.contract.config.ts \
  tests/contract/eval-metrics-cross-validation.contract.test.ts
```

Determinístico: sem chave de API, sem banco, sem rede. Roda no gate de PR.

## O que este resultado NÃO diz

**Não diz que o nosso recuperador é bom.** Ele valida a **medição**, não o sistema medido.
Um `recall@k` corretamente calculado sobre uma recuperação ruim continua sendo um número
certo sobre um resultado ruim.

**Não cobre `nDCG`.** A tabela da referência para NDCG usa um shape de entrada diferente
(com `AveragePrecision` no mesmo módulo) e a equivalência exigiria mapear convenções de
desconto que não foram verificadas aqui. Fica declarado como lacuna em vez de omitido — o
`ndcgAtK` segue coberto pelos nossos testes internos, que é uma garantia mais fraca.

**A execução ponta a ponta em nfcorpus foi feita** — ver a seção abaixo.

## Conclusão

As cinco métricas determinísticas deste repositório produzem os mesmos valores que a
implementação de referência sobre entradas idênticas. O `recall@k` do baseline do M10
(`0,146`) é um número **corretamente calculado** — o que ele diz sobre a qualidade do
recuperador é outra pergunta, e o embedder daquele baseline é um stub sem semântica.


## Execução ponta a ponta em nfcorpus (BEIR)

Dataset público real, baixado de `public.ukp.informatik.tu-darmstadt.de/thakur/BEIR`:
**3.633 documentos, 323 consultas, 12.334 julgamentos gold, 0 órfãos**.

```
casos=323  avaliados=323  erros=0
recall@k=0.0012  mrr=0.0261  ndcg@k=0.0126  hit_rate=0.0588
```

Reprodução:

```bash
packages/core/eval/fetch-nfcorpus.sh
THEORAG_EVAL_DATASET=nfcorpus pnpm --filter @usetheo/rag eval:live
```

O dataset **não é versionado** (5,3 MB convertidos): o par pequeno `fixtures/v1` fica no
repositório e dá o gate de PR; este é buscado sob demanda. Mesmo formato, mesmo carregador
— um só caminho de código, então o smoke exercita o que a execução real exercita.

### Os números são baixos, e isso é a resposta certa

`recall@k = 0,0012` sobre um benchmark real com `stubEmbed` — um embedder determinístico
**sem semântica** — é recuperação praticamente aleatória, que é exatamente o esperado. O
resultado **confirma** que o harness mede corretamente: um stub pontua como stub. Medir
qualidade real exige embedder real, e isso é o tier de juiz (agendado) ou trabalho próprio.

### Dois defeitos que só esta execução expôs

**1. O baseline era único para todos os datasets.** A primeira execução em nfcorpus
sobrescreveu o baseline do `v1` e reportou 3 "regressões" que eram apenas datasets
diferentes comparados entre si. Corrigido: um baseline por dataset.

**2. Datasets se contaminavam no mesmo índice.** As 24 perguntas do `v1` passaram a
competir contra os 3.633 documentos do nfcorpus, e o `recall@k` caiu de **0,146 para 0**.
O plano do M10 isolou o eval das outras *lanes* de integração; não previu que os datasets
se contaminassem entre si — defeito que só podia aparecer quando um segundo dataset
existisse. Corrigido com coleção por dataset e filtro de metadata no escopo da recuperação.
A prova da correção é o `v1` ter voltado a **0,1458**.

Os dois são do pior tipo: produzem números **plausíveis**. `0` parece "recuperador ruim",
não "índice poluído".
