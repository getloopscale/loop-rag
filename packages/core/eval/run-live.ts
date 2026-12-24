/**
 * Live eval runner for `looprag-core/eval` (eval-harness-live-wiring T3.1).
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
 * `main()` is the thin operator entrypoint (`pnpm --filter looprag-core eval:live`).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { compareToBaseline, parseBaseline, runEvaluation } from '../src/domain/eval/index.js';
import type { EvalConfig, EvalDataset, EvalReport, MetricThresholds, Regression } from '../src/domain/eval/index.js';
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
export function createLiveConfig(
  retriever: RetrieveFn,
  k: number,
  name = 'vector_live',
  /**
   * Scopes retrieval to a subset of the index. It exists because datasets in the same database
   * contaminate each other: without a scope, the 24 questions of `v1` compete against the 3633 documents
   * of nfcorpus and `recall@k` drops to 0: measured, not hypothetical. And the resulting number
   * looks like "bad retriever", not "polluted index", which is the worst kind of error.
   */
  filter?: Readonly<Record<string, unknown>>,
  strategy: 'vector' | 'hybrid' = 'vector',
): EvalConfig {
  return {
    name,
    retrieve: (question) => retriever.retrieve(RetrieveParamsSchema.parse({ query: question, top_k: k, strategy, ...(filter ? { filter } : {}) })),
  };
}

/**
 * Score the real retriever over a gold-labeled dataset. Gold labels are
 * `document_id`s (EC-1 — chunk ids are generated at ingest, unknowable in a
 * committed corpus), so the evaluator matches on `document_id`.
 */
export function runLiveEvaluation(
  retriever: RetrieveFn,
  dataset: EvalDataset,
  filter?: Readonly<Record<string, unknown>>,
  /** Measured next to `retriever`, over the same questions. */
  hybrid?: RetrieveFn,
): Promise<EvalReport> {
  const k = dataset.k ?? 5;
  const configs = [createLiveConfig(retriever, k, 'vector_live', filter)];
  if (hybrid !== undefined) configs.push(createLiveConfig(hybrid, k, 'hybrid_live', filter, 'hybrid'));
  return runEvaluation(dataset, configs, { matchOn: 'document_id' });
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

/** What a run did with the baseline. `passed` is what the process exit code reports. */
export interface BaselineOutcome {
  readonly passed: boolean;
  readonly regressions: readonly Regression[];
  readonly written: boolean;
}

/**
 * Compare a run with the baseline and decide if the run passes.
 *
 * The baseline is written only when there is none, or when the caller asks for it. Writing it on
 * every run turned a drop into the next reference, so the same drop was reported once and never
 * again. Scores measured at different `k` are not comparable, and comparing them is refused.
 */
export function settleBaseline(
  path: string,
  report: EvalReport,
  options: { readonly update: boolean },
): BaselineOutcome {
  const prior = readBaseline(path);
  if (prior === null || options.update) {
    writeBaseline(path, report);
    return { passed: true, regressions: [], written: true };
  }
  if (prior.k !== report.k) {
    throw new Error(
      `the baseline was measured at k=${prior.k} and this run at k=${report.k}: set LOOPRAG_EVAL_K=${prior.k}, or accept the new scores with LOOPRAG_EVAL_UPDATE_BASELINE=1`,
    );
  }
  const regressions = compareToBaseline(report, prior, DEFAULT_THRESHOLDS);
  return { passed: regressions.length === 0, regressions, written: false };
}

/**
 * Operator entrypoint. Requires a live pgvector (`LOOPRAG_PG_URI`), and **nothing else**.
 *
 * The sentence that was here until M10 said "+ a target corpus already ingested", and it was
 * exactly that unrecorded precondition that made the M0 proof irreproducible
 * (#183). The harness now ingests its own corpus.
 */
async function main(): Promise<void> {
  const pgUri = process.env['LOOPRAG_PG_URI'];
  if (!pgUri) {
    // Fail-fast (R4) — never write a zeroed baseline against a missing DB.
    throw new Error('LOOPRAG_PG_URI is not set — start pgvector and export the connection string.');
  }
  // Deferred here to keep the module import side-effect-free (unit/integration import the core only).
  const { Pool } = await import('pg');
  const { createHybridRetriever, createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  
  // M10 T3.1: the SELF-CONTAINED golden set replaces the old corpus, whose gold IDs were
  // all `<...>` templates and therefore measured nothing (#183).
  const { loadGoldenSet } = await import('./dataset-loader.js');
  const { ingestCorpus } = await import('./ingest-corpus.js');
  const { createStubEmbedder, createOpenAIEmbedder } = await import(
    '../src/domain/embedders/index.js'
  );

  // `LOOPRAG_EVAL_EMBEDDER=openai` measures with the REAL embedder. The default stays `stub`:
  // deterministic, free and enough to prove the mechanism measures. With the real one,
  // the number becomes comparable with the literature, and starts costing money per
  // run, which is exactly why it is not the default nor part of the PR gate.
  const useReal = process.env['LOOPRAG_EVAL_EMBEDDER'] === 'openai';
  const embedder = useReal ? createOpenAIEmbedder() : createStubEmbedder();

  // `LOOPRAG_EVAL_DATASET` chooses the golden set. Default `v1` (the small versioned pair);
  // `nfcorpus` is the public benchmark, fetched on demand (ADR D2 of the blueprint: same
  // format, same loader, two scales: a single code path, so the smoke
  // exercises what the real run exercises).
  const datasetName = process.env['LOOPRAG_EVAL_DATASET'] ?? 'v1';
  const goldenDir = fileURLToPath(new URL(`./fixtures/${datasetName}`, import.meta.url));
  // One baseline PER DATASET. The first run on nfcorpus overwrote the baseline of the
  // `v1` golden set and reported 3 'regressions' that were just different datasets being
  // compared with each other: comparing apples to oranges is worse than not comparing, because
  // it produces an alarm that looks like signal.
  // The NAMESPACE includes the embedder; the dataset directory does not. Without this, measuring the same
  // golden set with stub and with a real embedder would require DUPLICATING the fixtures directory, which
  // was the workaround of the first version, and duplicating data to vary configuration is how one
  // corpus becomes two truths that diverge silently.
  const DATASET_ID = useReal ? `${datasetName}-openai` : datasetName;
  const baselinePath = fileURLToPath(
    new URL(`./baselines/eval-baseline-${DATASET_ID}.json`, import.meta.url),
  );

  const pool = new Pool({ connectionString: pgUri });
  try {
    const golden = loadGoldenSet(goldenDir);

    // The harness ingests its OWN corpus before measuring. This is what makes the result
    // reproducible on a clean machine, and it is the difference between this runner and the previous one,
    // which required a database populated beforehand by someone.
    //
      // The embedder is the SAME at ingestion and at query: by construction, `embedder` is
      // used in both. Indexing with one function and querying with another would produce noise
      // that would look like poor retrieval quality.
      const ingested = await ingestCorpus(pool, golden.corpus, {
        datasetId: DATASET_ID,
        embedBatch: (texts) => embedder.embedBatch([...texts]),
        provider: useReal ? 'openai' : 'stub',
        model: useReal ? 'text-embedding-3-small' : 'stub',
      });
    process.stderr.write(
      `corpus: ${ingested.documents} ingested, ${ingested.skipped} already present\n`,
    );

    const retriever = createVectorRetriever({ pool, embedder });
    // #195: `k` is configurable, default 10 in the first baseline. The published BEIR numbers are @10; measuring
    // @5 and comparing them with the literature would be an unfair comparison in our favor, because
    // cutting earlier favors nDCG when the hits are at the top.
    // Without the variable, a run uses the `k` of its baseline, so the two are comparable.
    const K = Number(process.env['LOOPRAG_EVAL_K'] ?? readBaseline(baselinePath)?.k ?? '10');
    const dataset = {
      k: K,
      cases: golden.queries.map((q) => ({
        id: q.id,
        question: q.question,
        gold_chunk_ids: Object.keys(golden.qrels[q.id] ?? {}).map(
          (corpusId) => `eval:${DATASET_ID}:${corpusId}`,
        ),
        // #195: the grades came from the file and were DROPPED here. In a graded dataset
        // such as nfcorpus (grades 1 and 2), dropping them makes nDCG measure a definition
        // different from the official one, and the number stops being comparable with the literature.
        gold_grades: new Map(
          Object.entries(golden.qrels[q.id] ?? {}).map(
            ([corpusId, grade]) => [`eval:${DATASET_ID}:${corpusId}`, grade] as const,
          ),
        ),
      })),
    };
    const report = await runLiveEvaluation(retriever, dataset, { dataset: DATASET_ID }, createHybridRetriever({ pool, embedder }));

    const update = process.env['LOOPRAG_EVAL_UPDATE_BASELINE'] === '1';
    const outcome = settleBaseline(baselinePath, report, { update });

    process.stdout.write(`${JSON.stringify({ report, ...outcome, baseline: baselinePath }, null, 2)}\n`);
    if (!outcome.passed) {
      process.stderr.write(`eval regression(s) detected: ${outcome.regressions.length}\n`);
      process.exitCode = 1;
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
