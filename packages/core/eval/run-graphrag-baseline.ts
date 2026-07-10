/**
 * ROADMAP.md M19 (GraphRAG Stage 1, plan T3.2) — the stratified baseline runner.
 *
 * Loads the committed stratified dataset (local_fact / global_sensemaking / multi_hop)
 * and scores a retriever over it, producing the per-stratum baseline the M20 graph
 * retriever must beat (blueprint ADR D3). Reuses `run-live.ts` for the evaluation +
 * baseline I/O (DRY — one metric definition, one baseline format). Pure core
 * (`runGraphragBaseline`) is injected the retriever; seeding + wiring live in the caller.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { EvalDataset, EvalReport } from '../src/domain/eval/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

import { runLiveEvaluation, writeBaseline } from './run-live.js';

export const DATASET_PATH = fileURLToPath(new URL('./datasets/graphrag-stage1.json', import.meta.url));
export const BASELINE_PATH = fileURLToPath(new URL('./baselines/graphrag-stage1-baseline.json', import.meta.url));

export function loadStage1Dataset(): EvalDataset {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as EvalDataset;
}

/** Score the retriever over the stratified dataset (gold = document_id). */
export function runGraphragBaseline(retriever: Pick<Retriever, 'retrieve'>): Promise<EvalReport> {
  return runLiveEvaluation(retriever, loadStage1Dataset());
}

export { writeBaseline };
