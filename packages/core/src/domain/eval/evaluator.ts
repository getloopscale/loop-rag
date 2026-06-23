/**
 * Evaluator for `@usetheo/rag/eval` (M2 eval-harness, ADR D6).
 *
 * `runEvaluation` scores each `EvalConfig` over a gold-labeled `EvalDataset`,
 * reporting retrieval recall@k / MRR (deterministic) and — when the config has
 * an `answer` fn and a `Grader` is injected — answer faithfulness (the one
 * non-deterministic axis). Per-case fail-soft: a case whose `retrieve`/`answer`
 * throws is excluded from the means and counted in `errored` (EC-1: means over
 * an empty set are 0, never NaN). Latency uses an injectable clock for
 * deterministic tests.
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import { mean, meanFaithfulness, mrr, recallAtK } from './metrics.js';
import type { ConfigReport, EvalConfig, EvalDataset, EvalDeps, EvalReport } from './types.js';

const DEFAULT_K = 5;

function idsOf(chunks: readonly ScoredChunk[], matchOn: 'id' | 'document_id'): string[] {
  return chunks.map((c) => (matchOn === 'document_id' ? c.document_id : c.id));
}

async function scoreConfig(
  config: EvalConfig,
  dataset: EvalDataset,
  k: number,
  deps: EvalDeps,
): Promise<ConfigReport> {
  const matchOn = deps.matchOn ?? 'id';
  const now = deps.now ?? Date.now;
  const recalls: number[] = [];
  const mrrs: number[] = [];
  const faithfulnesses: boolean[] = [];
  let errored = 0;

  const start = now();
  for (const evalCase of dataset.cases) {
    try {
      const retrieved = await config.retrieve(evalCase.question);
      const ids = idsOf(retrieved, matchOn);
      recalls.push(recallAtK(ids, evalCase.gold_chunk_ids, k));
      mrrs.push(mrr(ids, evalCase.gold_chunk_ids));

      if (config.answer && deps.grader) {
        const { answer, chunks } = await config.answer(evalCase.question);
        const grounded = await deps.grader.gradeGroundedness(answer, chunks);
        faithfulnesses.push(grounded);
      }
    } catch {
      // Per-case fail-soft: one bad case must not abort the whole config run.
      errored += 1;
    }
  }
  const latency_ms = now() - start;

  const measuresFaithfulness = Boolean(config.answer && deps.grader);
  return {
    recall_at_k: mean(recalls),
    mrr: mean(mrrs),
    faithfulness: measuresFaithfulness ? meanFaithfulness(faithfulnesses) : null,
    cases: dataset.cases.length,
    errored,
    latency_ms,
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
