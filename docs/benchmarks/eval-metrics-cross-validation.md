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

**Não é execução ponta a ponta em nfcorpus.** O DoD do M11 previa também rodar o nosso
recuperador sobre o dataset público. Isso exige baixar ~3,6k documentos e um embedder real,
e não foi feito neste ciclo. A comparação função a função é a metade que dá o sinal mais
forte por custo mais baixo: ela isola a matemática, que é onde um erro passaria despercebido
por mais tempo.

## Conclusão

As cinco métricas determinísticas deste repositório produzem os mesmos valores que a
implementação de referência sobre entradas idênticas. O `recall@k` do baseline do M10
(`0,146`) é um número **corretamente calculado** — o que ele diz sobre a qualidade do
recuperador é outra pergunta, e o embedder daquele baseline é um stub sem semântica.
