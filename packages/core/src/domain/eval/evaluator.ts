/**
 * Evaluator for `looprag-core/eval` (M2 eval-harness, ADR D6).
 *
 * `runEvaluation` scores each `EvalConfig` over a gold-labeled `EvalDataset`,
 * reporting retrieval recall@k / MRR (deterministic) and — when the config has
 * an `answer` fn and a `Grader` is injected — answer faithfulness (the one
 * non-deterministic axis). Per-case fail-soft: a case whose `retrieve`/`answer`
 * throws is excluded from the means and counted in `errored` (with up to 3
 * `error_samples` for diagnosis — Rule 8) while `evaluated` exposes the means'
 * denominator so a high error rate cannot masquerade as a perfect score (EC-1:
 * means over an empty set are 0, never NaN). Latency uses an injectable clock
 * for deterministic tests. Cost is intentionally NOT reported here: deterministic
 * fixtures incur no LLM cost; a real cost-delta belongs to live-mode wiring
 * (deferred, see the eval-harness plan Drawbacks).
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

import { hitRateAtK, mean, meanFaithfulness, mrr, ndcgAtK, precisionAtK, recallAtK } from './metrics.js';
import type {
  ConfigReport,
  EvalConfig,
  EvalDataset,
  EvalDeps,
  EvalReport,
  StratumMetrics,
} from './types.js';

const DEFAULT_K = 5;
const MAX_ERROR_SAMPLES = 3;

function idsOf(chunks: readonly ScoredChunk[], matchOn: 'id' | 'document_id'): string[] {
  return chunks.map((c) => (matchOn === 'document_id' ? c.document_id : c.id));
}

/** Mutable per-bucket accumulator (top-level and per-stratum share this shape). */
interface Acc {
  recalls: number[];
  mrrs: number[];
  precisions: number[];
  hitRates: number[];
  ndcgs: number[];
  faithfulnesses: boolean[];
  errored: number;
}

function emptyAcc(): Acc {
  return { recalls: [], mrrs: [], precisions: [], hitRates: [], ndcgs: [], faithfulnesses: [], errored: 0 };
}

function metricsOf(acc: Acc, measuresFaithfulness: boolean): StratumMetrics {
  return {
    recall_at_k: mean(acc.recalls),
    mrr: mean(acc.mrrs),
    precision_at_k: mean(acc.precisions),
    hit_rate_at_k: mean(acc.hitRates),
    ndcg_at_k: mean(acc.ndcgs),
    faithfulness: measuresFaithfulness ? meanFaithfulness(acc.faithfulnesses) : null,
    evaluated: acc.recalls.length,
    errored: acc.errored,
  };
}

async function scoreConfig(
  config: EvalConfig,
  dataset: EvalDataset,
  k: number,
  deps: EvalDeps,
): Promise<ConfigReport> {
  const matchOn = deps.matchOn ?? 'id';
  const now = deps.now ?? Date.now;
  const flat = emptyAcc();
  const buckets = new Map<string, Acc>();
  const errorSamples: string[] = [];

  const bucketFor = (key: string): Acc => {
    let b = buckets.get(key);
    if (b === undefined) {
      b = emptyAcc();
      buckets.set(key, b);
    }
    return b;
  };

  const start = now();
  for (const evalCase of dataset.cases) {
    const bucket = bucketFor(evalCase.stratum ?? 'all');
    try {
      const retrieved = await config.retrieve(evalCase.question);
      const ids = idsOf(retrieved, matchOn);
      const r = recallAtK(ids, evalCase.gold_chunk_ids, k);
      const m = mrr(ids, evalCase.gold_chunk_ids);
      const p = precisionAtK(ids, evalCase.gold_chunk_ids, k);
      const h = hitRateAtK(ids, evalCase.gold_chunk_ids, k);
      // #195: with a graded dataset, the grade goes into the nDCG gain. Without `gold_grades` the
      // array takes the binary path, which is the previous behavior.
      const n = ndcgAtK(ids, evalCase.gold_grades ?? evalCase.gold_chunk_ids, k);
      for (const acc of [flat, bucket]) {
        acc.recalls.push(r);
        acc.mrrs.push(m);
        acc.precisions.push(p);
        acc.hitRates.push(h);
        acc.ndcgs.push(n);
      }

      if (config.answer && deps.grader) {
        const { answer, chunks } = await config.answer(evalCase.question);
        // v9-M3 review F-wire-3: DELIBERATELY untenanted. This is the offline eval
        // harness — it runs from a script against a fixture set, with no Principal and
        // therefore no workspace in scope. It resolves the shared `openai:__unknown__`
        // circuit, which is the honest key for traffic that belongs to no tenant. Stated
        // here rather than left silent, so the omission is a decision and not an oversight.
        const grounded = await deps.grader.gradeGroundedness(answer, chunks, { question: evalCase.question });
        flat.faithfulnesses.push(grounded);
        bucket.faithfulnesses.push(grounded);
      }
    } catch (err) {
      // Per-case fail-soft: one bad case must not abort the whole config run.
      // Capture the diagnostic (Unbreakable Rule 8 — fail with context, not
      // silently); cap samples so a fully-broken config does not flood the report.
      flat.errored += 1;
      bucket.errored += 1;
      if (errorSamples.length < MAX_ERROR_SAMPLES) {
        errorSamples.push(`${evalCase.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  const latency_ms = now() - start;

  const measuresFaithfulness = Boolean(config.answer && deps.grader);
  const by_stratum: Record<string, StratumMetrics> = {};
  for (const [key, acc] of buckets) by_stratum[key] = metricsOf(acc, measuresFaithfulness);

  const top = metricsOf(flat, measuresFaithfulness);
  return {
    recall_at_k: top.recall_at_k,
    mrr: top.mrr,
    precision_at_k: top.precision_at_k,
    hit_rate_at_k: top.hit_rate_at_k,
    ndcg_at_k: top.ndcg_at_k,
    faithfulness: top.faithfulness,
    cases: dataset.cases.length,
    evaluated: dataset.cases.length - flat.errored,
    errored: flat.errored,
    error_samples: errorSamples,
    latency_ms,
    by_stratum,
  };
}

/** Score every config over the dataset; returns a per-config comparison report. */
export async function runEvaluation(
  dataset: EvalDataset,
  configs: readonly EvalConfig[],
  deps: EvalDeps = {},
): Promise<EvalReport> {
  const k = dataset.k ?? DEFAULT_K;
  const entries: [string, ConfigReport][] = [];
  for (const config of configs) {
    entries.push([config.name, await scoreConfig(config, dataset, k, deps)]);
  }
  return { k, configs: Object.fromEntries(entries) };
}
