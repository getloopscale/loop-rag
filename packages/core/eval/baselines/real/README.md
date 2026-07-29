# Baselines com embedder REAL — referência histórica, não gate

Estes números vêm de execuções com `LOOPKNOWLEDGE_EVAL_EMBEDDER=openai` e **custam chamadas de API
por execução**. Por isso são referência, e **não** o gate de PR: o gate roda com `stubEmbed`,
que é determinístico e gratuito.

## Medido em 2026-07-29 — `text-embedding-3-small`, **nDCG graduado**, **k=10**

| Dataset | Documentos | Consultas | nDCG@10 | MRR | hit@10 | precision@10 | recall@10 |
|---|---|---|---|---|---|---|---|
| `nfcorpus` (BEIR) | 3.633 | 323 | **0.3740** | 0.5769 | 0.7523 | 0.2833 | 0.1818 |

## Comparação com a literatura — agora ela é válida (#195 fechada)

| | nDCG@10 |
|---|---|
| **Nós** | **0.3740** |
| BM25 (BEIR, publicado) | ≈ 0,325 |
| Recuperadores densos (BEIR, faixa publicada) | 0,19 – 0,38 |

**A comparação passou a ser legítima porque as duas divergências foram fechadas:**

1. **nDCG graduado.** O nosso era binário (ganho sempre 1) enquanto o nfcorpus tem 11.758
   julgamentos de grau 1 e 576 de grau 2. Agora usa `2^rel − 1` com IDCG ordenado por grau
   decrescente — a definição do `pytrec_eval`, que é o que o BEIR usa.
2. **k=10.** Os números publicados são @10; medir @5 e comparar seria injusto a nosso favor,
   porque cortar mais cedo favorece o nDCG quando os acertos estão no topo.

**O número CAIU ao ficar honesto:** de `0,4143` (@5, binário) para `0.3740` (@10,
graduado). As duas correções puxaram para baixo, cada uma removendo uma inflação diferente.

## O que estes números NÃO dizem

**Não são um leaderboard.** Uma comparação rigorosa exigiria rodar as duas implementações
sobre o mesmo `run` file, para descartar divergência em casos de borda — empate de score,
por exemplo. O que está validado é a **fórmula** (6 asserções aritméticas em
`tests/contract/ndcg-cross-validation.contract.test.ts`), não a equivalência total de
implementação.

**Não medem o produto inteiro.** É recuperação vetorial pura: sem rerank, sem híbrido, sem
os estágios que o pipeline real aplica.

## O que estes números SERVEM para

Detectar regressão nossa. São determinísticos, consistentes entre execuções e reagem a
mudança real de qualidade — o contraste stub → real (nDCG 0,0126 → 0.3740) é a prova.
Se o recuperador piorar, o harness acusa.

## Reprodução

```bash
packages/core/eval/fetch-nfcorpus.sh
export OPENAI_API_KEY=...        # nunca commitado
LOOPKNOWLEDGE_EVAL_EMBEDDER=openai LOOPKNOWLEDGE_EVAL_DATASET=nfcorpus \
  pnpm --filter looprag eval:live
```

`LOOPKNOWLEDGE_EVAL_K` ajusta o corte (default 10).
