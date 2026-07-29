# Baselines com embedder REAL — referência histórica, não gate

Estes números vêm de execuções com `LOOPKNOWLEDGE_EVAL_EMBEDDER=openai` e **custam chamadas de
API por execução**. Por isso eles são referência, e **não** o gate de PR: o gate roda com
`stubEmbed`, que é determinístico e gratuito.

## Medido em 2026-07-29 (`text-embedding-3-small`)

| Dataset | Documentos | Consultas | nDCG@5 | MRR | hit@5 | precision@5 | recall@5 |
|---|---|---|---|---|---|---|---|
| `v1` (nossa documentação) | 45 | 24 | **0,9013** | 0,8958 | 0,9167 | 0,2333 | 0,9167 |
| `nfcorpus` (BEIR) | 3.633 | 323 | **0,4143** | 0,5668 | 0,6997 | 0,3585 | 0,1409 |

## Como ler estes números

**O `recall@5` do nfcorpus é baixo por construção, não por defeito.** O dataset tem 12.334
julgamentos gold para 323 consultas — cerca de 38 documentos relevantes por pergunta.
Recuperar 5 nunca poderia cobrir mais que ~13% deles. Nesse benchmark, `nDCG` e `MRR` são as
métricas informativas; `recall@5` não é.

> ## ⚠️ ESTES NÚMEROS NÃO SÃO COMPARÁVEIS COM A LITERATURA (#195)
>
> **Nosso `nDCG` é BINÁRIO; o nfcorpus é GRADUADO.** O dataset tem 11.758 julgamentos de grau 1
> e 576 de grau 2, e o nosso `ndcgAtK` (`metrics.ts:59`) usa ganho **sempre 1**, ignorando o
> grau. O nDCG oficial do BEIR usa ganho graduado (`2^rel − 1`) com IDCG ordenado por grau.
>
> Não é diferença de calibração — são **definições diferentes**. O `nDCG@5 = 0,4143` mede uma
> coisa; os números publicados medem outra.
>
> Há ainda uma segunda diferença, menor: os publicados são **@10**, o nosso é **@5**.
>
> **Uma versão anterior deste arquivo afirmava que o resultado estava "na mesma ordem de
> grandeza dos sistemas publicados". A afirmação não se sustenta e foi retirada.**
>
> Até a #195 fechar, **nenhum número de nDCG deste repositório deve ser citado em comparação
> externa**.

**Para que estes números SERVEM:** detectar regressão nossa. São determinísticos, consistentes
entre execuções, e reagem a mudança real de qualidade — o contraste stub → real (0,0126 →
0,4143 no nfcorpus) é a prova. Se o recuperador piorar, o harness acusa.

## O contraste que valida o harness

| | stub | real |
|---|---|---|
| `v1` nDCG@5 | 0,0866 | 0,9013 |
| `nfcorpus` nDCG@5 | 0,0126 | 0,4143 |

O stub pontua como ruído nos dois. O embedder real sobe em ambos, e sobe **menos** no
benchmark difícil que no corpus fácil — exatamente o comportamento esperado de uma medição
que funciona. É a evidência mais forte de que o harness mede o que diz medir.

## Reprodução

```bash
packages/core/eval/fetch-nfcorpus.sh
export OPENAI_API_KEY=...        # nunca commitado
LOOPKNOWLEDGE_EVAL_EMBEDDER=openai LOOPKNOWLEDGE_EVAL_DATASET=nfcorpus \
  pnpm --filter looprag eval:live
```
