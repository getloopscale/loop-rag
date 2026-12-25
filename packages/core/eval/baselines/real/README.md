# Baselines with a REAL embedder: historical reference, not a gate

These numbers come from runs with `LOOPRAG_EVAL_EMBEDDER=openai` and **cost API calls
per run**. That is why they are a reference, and **not** the PR gate: the gate runs with `stubEmbed`,
which is deterministic and free.

## Measured on 2026-07-29: `text-embedding-3-small`, **graded nDCG**, **k=10**

| Dataset | Documents | Queries | nDCG@10 | MRR | hit@10 | precision@10 | recall@10 |
|---|---|---|---|---|---|---|---|
| `nfcorpus` (BEIR) | 3,633 | 323 | **0.3740** | 0.5769 | 0.7523 | 0.2833 | 0.1818 |

## Comparison with the literature: now it is valid (#195 closed)

| | nDCG@10 |
|---|---|
| **Ours** | **0.3740** |
| BM25 (BEIR, published) | ≈ 0.325 |
| Dense retrievers (BEIR, published range) | 0.19 to 0.38 |

**The comparison became legitimate because the two divergences were closed:**

1. **Graded nDCG.** Ours was binary (gain always 1) while nfcorpus has 11,758
   judgments of grade 1 and 576 of grade 2. It now uses `2^rel − 1` with IDCG sorted by decreasing
   grade: the definition of `pytrec_eval`, which is what BEIR uses.
2. **k=10.** The published numbers are @10; measuring @5 and comparing would be unfair in our favor,
   because cutting earlier favors nDCG when the hits are at the top.

**The number WENT DOWN on becoming honest:** from `0.4143` (@5, binary) to `0.3740` (@10,
graded). Both fixes pulled it down, each removing a different inflation.

## What these numbers do NOT say

**They are not a leaderboard.** A rigorous comparison would require running both implementations
over the same `run` file, to rule out divergence in edge cases (score ties,
for example). What is validated is the **formula** (6 arithmetic assertions in
`tests/contract/ndcg-cross-validation.contract.test.ts`), not full implementation
equivalence.

**They do not measure the whole product.** It is pure vector retrieval: no rerank, no hybrid, none of
the stages the real pipeline applies.

## What these numbers ARE good for

Detecting our own regressions. They are deterministic, consistent between runs and react to
real quality changes: the stub → real contrast (nDCG 0.0126 → 0.3740) is the proof.
If the retriever gets worse, the harness reports it.

## Reproduction

```bash
packages/core/eval/fetch-nfcorpus.sh
export OPENAI_API_KEY=...        # never committed
LOOPRAG_EVAL_EMBEDDER=openai LOOPRAG_EVAL_DATASET=nfcorpus \
  pnpm --filter looprag eval:live
```

`LOOPRAG_EVAL_K` adjusts the cutoff (default 10).
