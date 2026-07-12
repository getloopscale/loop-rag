/**
 * ROADMAP-v5.md M2 (plan T3.1, ADR D6) — the multi-config global-sensemaking GATE runner.
 *
 * The M20 gate scored ONE config (`vector_live`). M2's DoD compares `strategy:'global'` against the
 * best of {hybrid+rerank, graph-bounded} on the `global_sensemaking` stratum. The evaluator already
 * accepts multiple named configs (`runEvaluation(dataset, configs[])`); this runner wires the three
 * comparison configs + computes the per-stratum win. Pure core: retrievers are injected; the caller
 * seeds the corpus + communities + reports.
 *
 * Honest scope: a GO here is a STRUCTURAL win — `strategy:'global'` surfaces the corpus-level community
 * whose report maps to the gold document, which chunk-level (hybrid) and entity-anchor (graph-bounded)
 * retrieval structurally miss. The SEMANTIC quality (do real LLM summaries + real embeddings cosine-
 * match real global queries?) is validated separately by a live-embedding run (documented caveat).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { GLOBAL_CONFIG, GRAPH_BOUNDED_CONFIG, HYBRID_RERANK_CONFIG, runEvaluation } from '../src/domain/eval/index.js';
import type { EvalDataset, EvalReport } from '../src/domain/eval/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

import { createLiveConfig } from './run-live.js';

export const DATASET_PATH = fileURLToPath(new URL('./datasets/graphrag-stage1.json', import.meta.url));

export { GLOBAL_CONFIG, GRAPH_BOUNDED_CONFIG, HYBRID_RERANK_CONFIG };

export interface GateRetrievers {
  readonly global: Pick<Retriever, 'retrieve'>;
  readonly hybridRerank: Pick<Retriever, 'retrieve'>;
  readonly graphBounded: Pick<Retriever, 'retrieve'>;
}

export function loadStage1Dataset(): EvalDataset {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as EvalDataset;
}

/** Score the three configs over the stratified dataset (gold = document_id). */
export function runGlobalGate(retrievers: GateRetrievers, dataset: EvalDataset = loadStage1Dataset()): Promise<EvalReport> {
  const k = dataset.k ?? 5;
  return runEvaluation(
    dataset,
    [
      createLiveConfig(retrievers.global, k, GLOBAL_CONFIG),
      createLiveConfig(retrievers.hybridRerank, k, HYBRID_RERANK_CONFIG),
      createLiveConfig(retrievers.graphBounded, k, GRAPH_BOUNDED_CONFIG),
    ],
    { matchOn: 'document_id' },
  );
}

export { computeGateVerdict, type GateVerdict } from '../src/domain/eval/index.js';
