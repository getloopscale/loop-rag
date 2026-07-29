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

**Comparação com a literatura exige cuidado com o `k`.** Os números publicados de BEIR para
nfcorpus são tipicamente **nDCG@10** (BM25 ≈ 0,325; recuperadores densos entre 0,19 e 0,38).
O nosso é **@5**, e cortar em 5 favorece o nDCG quando os acertos estão no topo. Afirmar
superioridade a partir desta tabela seria comparação injusta a nosso favor — para isso é
preciso rodar com `k=10`.

O que a tabela sustenta: o resultado está **na mesma ordem de grandeza** dos sistemas
publicados, e não é ruído.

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
