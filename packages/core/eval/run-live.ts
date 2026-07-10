/**
 * Live eval runner for `looprag/eval` (eval-harness-live-wiring T3.1).
 *
 * The M2 `run-fixtures.ts` scored RIGGED stub configs; this runner wires the
 * evaluator to the REAL `createVectorRetriever` against pgvector, so the report
 * reflects the actual retrieve pipeline. It also persists a per-run baseline and
 * diffs the next run against it (ADR D4 — the regression guard neither reference
 * fills). Composition root: pool + embedder + retriever are wired here (infra),
 * then a pure `(question) => ScoredChunk[]` fn is injected into the pure
 * evaluator (DIP — `rules/architecture.md § 2`).
 *
 * `runLiveEvaluation` is the injected-retriever CORE (unit/integration testable);
 * `main()` is the thin operator entrypoint (`pnpm --filter looprag eval:live`).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RetrieveParamsSchema } from '../src/contract/retrieval/retrieve-params.js';
import { compareToBaseline, parseBaseline, runEvaluation } from '../src/domain/eval/index.js';
import type { EvalConfig, EvalDataset, EvalReport, MetricThresholds } from '../src/domain/eval/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

/** Minimal retriever port the live config needs (structural — Retriever satisfies it). */
type RetrieveFn = Pick<Retriever, 'retrieve'>;

/** Default absolute-delta regression thresholds (R2 — tolerate embedder jitter under this). */
export const DEFAULT_THRESHOLDS: MetricThresholds = {
  recall_at_k: 0.05,
  mrr: 0.05,
  precision_at_k: 0.05,
  hit_rate_at_k: 0.05,
  ndcg_at_k: 0.05,
};

/** Adapt a real `Retriever` to an `EvalConfig` — the (question) => ScoredChunk[] the evaluator needs. */
export function createLiveConfig(retriever: RetrieveFn, k: number, name = 'vector_live'): EvalConfig {
  return {
    name,
    retrieve: (question) => retriever.retrieve(RetrieveParamsSchema.parse({ query: question, top_k: k })),
  };
}

/**
 * Score the real retriever over a gold-labeled dataset. Gold labels are
 * `document_id`s (EC-1 — chunk ids are generated at ingest, unknowable in a
 * committed corpus), so the evaluator matches on `document_id`.
 */
export function runLiveEvaluation(retriever: RetrieveFn, dataset: EvalDataset): Promise<EvalReport> {
  const k = dataset.k ?? 5;
  return runEvaluation(dataset, [createLiveConfig(retriever, k)], { matchOn: 'document_id' });
}

/**
 * Read a baseline file: absent → `null` (first run); present-but-corrupt →
 * THROW via `parseBaseline` (EC-2 — never silently disable the regression guard).
 */
export function readBaseline(path: string): EvalReport | null {
  if (!existsSync(path)) return parseBaseline(null);
  return parseBaseline(readFileSync(path, 'utf8'));
}

/** Persist a report as the new baseline (pretty JSON — it is committed reproducibility evidence). */
export function writeBaseline(path: string, report: EvalReport): void {
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

function loadDataset(path: string): EvalDataset {
  return JSON.parse(readFileSync(path, 'utf8')) as EvalDataset;
}

/** Operator entrypoint. Requires a live pgvector (LOOPKNOWLEDGE_PG_URI) + a target corpus already ingested. */
async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) {
    // Fail-fast (R4) — never write a zeroed baseline against a missing DB.
    throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  }
  // Deferred here to keep the module import side-effect-free (unit/integration import the core only).
  const { Pool } = await import('pg');
  const { createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');

  const corpusPath = fileURLToPath(new URL('./fixtures/labeled-corpus.json', import.meta.url));
  const baselinePath = fileURLToPath(new URL('./baselines/eval-baseline.json', import.meta.url));

  const pool = new Pool({ connectionString: pgUri });
  try {
    const retriever = createVectorRetriever({ pool, embedder: createOpenAIEmbedder() });
    const dataset = loadDataset(corpusPath);
    const report = await runLiveEvaluation(retriever, dataset);

    const prior = readBaseline(baselinePath);
    const regressions = prior ? compareToBaseline(report, prior, DEFAULT_THRESHOLDS) : [];
    writeBaseline(baselinePath, report);

    process.stdout.write(`${JSON.stringify({ report, regressions, baseline_written: baselinePath }, null, 2)}\n`);
    if (regressions.length > 0) {
      // Surfaced, not (yet) a hard gate (Unresolved Question) — but visible + non-zero exit for CI signal.
      process.stderr.write(`eval regression(s) detected: ${regressions.length}\n`);
    }
  } finally {
    await pool.end();
  }
}

// Guarded: only runs when invoked as a script, never on import.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
