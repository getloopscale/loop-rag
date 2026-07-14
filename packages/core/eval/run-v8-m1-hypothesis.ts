/**
 * ROADMAP-v8 M1 T2.1 — the multi-run hypothesis-test DRIVER.
 *
 * Runs the M0 harness N>=3 times (each run: a router-auto-selected path + an
 * always-vector path over the bounded corpus), aggregates the per-stratum metrics
 * as mean±std (`aggregatePerStratum`, T1.1), computes the GO/NO-GO verdict
 * (`computeM1Verdict`, T1.2), reports the router's classifier accuracy as the
 * guardrail (`classifierMetrics`), and writes a dated audit. Repeatable from
 * `pnpm --filter looprag eval:v8-m1`.
 *
 * DIP (EC-1, `rules/architecture.md § 2`): `runV8M1` takes an INJECTED `runOnce`
 * seam so the aggregation + verdict + errored-run exclusion are unit-testable with
 * zero OpenAI/Postgres (the integration test injects a fake `runOnce`). The thin
 * `main()` is the impure composition root: it builds the real router (the v7-M2
 * production `createLlmQueryClassifier` under the M0 LLM timeout, EC-1) + vector
 * retrievers, ingests the bounded corpus per run, runs `runV8ScaleEval` per path,
 * renames the metric keys into the per-stratum shape the aggregator reads, and
 * persists the audit. Heavy infra is deferred-imported so this module is
 * import-side-effect-free (tests import only the core).
 *
 * Honesty (Rule 3): a run that ERRORS (ingest/extraction failure) is EXCLUDED from
 * the aggregate (never imputed); when fewer than `MIN_RUNS` succeed, the result
 * carries `flag: 'insufficient_runs'` and the audit says so — it does NOT fabricate
 * a confident verdict from too few runs.
 */
import { fileURLToPath } from 'node:url';

import {
  aggregatePerStratum,
  classifierMetrics,
  computeM1Verdict,
} from '../src/domain/eval/index.js';
import type {
  AggregatedStrata,
  ClassificationReport,
  EvalCase,
  M1Verdict,
  PerStratumMetrics,
} from '../src/domain/eval/index.js';
import type { QueryClass } from '../src/domain/query-classifier/index.js';

/** The ROADMAP-v8 statistical-rigor floor — below this the verdict is flagged, not fabricated. */
export const MIN_RUNS = 3;

/** One (gold, predicted) classification pair for the router-accuracy guardrail. */
export interface RouterClassification {
  readonly gold: QueryClass;
  readonly predicted: QueryClass;
}

/** Injected deps (DIP). `runOnce(i)` produces one run's per-stratum metrics (impure at the composition root). */
export interface V8M1Deps {
  /** Run the harness once (router + vector paths) → per-stratum metrics for run `i`. */
  readonly runOnce: (i: number) => Promise<PerStratumMetrics>;
  /** How many runs to attempt (>= MIN_RUNS for a rigorous verdict). */
  readonly runs: number;
  /** Optional router classifications collected across runs → the accuracy guardrail. */
  readonly classifications?: readonly RouterClassification[];
  /** Sink for per-run error diagnostics (default: stderr). Injected for deterministic tests. */
  readonly onRunError?: (i: number, err: unknown) => void;
}

/** The driver result: aggregated stats, the verdict, the optional classifier report, run count, and a flag. */
export interface V8M1Result {
  readonly aggregated: AggregatedStrata;
  readonly verdict: M1Verdict;
  readonly classifier?: ClassificationReport<QueryClass>;
  /** Number of SUCCESSFUL runs (errored runs excluded). */
  readonly runs: number;
  /** Set to `insufficient_runs` when fewer than MIN_RUNS succeeded (honest, not a fabricated verdict). */
  readonly flag?: 'insufficient_runs';
}

const QUERY_CLASSES: readonly QueryClass[] = ['local_fact', 'global_sensemaking', 'multi_hop'];

/**
 * Run the N-run hypothesis test over the injected `runOnce` seam. Errored runs are
 * excluded from the aggregate; <MIN_RUNS successful → `flag: 'insufficient_runs'`.
 * PURE-CORE apart from the injected `runOnce`: the aggregation + verdict are the
 * pure Phase-1 pieces.
 */
export async function runV8M1(deps: V8M1Deps): Promise<V8M1Result> {
  const onRunError =
    deps.onRunError ??
    ((i: number, err: unknown): void => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`WARN v8-m1: run ${i} excluded — ${msg}\n`);
    });

  const perRun: PerStratumMetrics[] = [];
  for (let i = 0; i < deps.runs; i++) {
    try {
      perRun.push(await deps.runOnce(i));
    } catch (err) {
      onRunError(i, err);
    }
  }

  const aggregated = aggregatePerStratum(perRun);
  const verdict = computeM1Verdict(aggregated);
  const classifier =
    deps.classifications !== undefined ? classifierMetrics(deps.classifications, QUERY_CLASSES) : undefined;

  const result: V8M1Result = {
    aggregated,
    verdict,
    runs: perRun.length,
    ...(classifier !== undefined ? { classifier } : {}),
    ...(perRun.length < MIN_RUNS ? { flag: 'insufficient_runs' as const } : {}),
  };
  return result;
}

/**
 * Collect the router-accuracy guardrail pairs over the UNIQUE eval cases (H1 fix).
 * Each case is classified ONCE and labeled with its TRUE `stratum` as gold — never a
 * hardcoded `global_sensemaking`. A correct `local_fact`/`multi_hop` prediction is a HIT,
 * not a miss against a wrong global gold. Cases without a declared `stratum` are skipped
 * (no fabricated gold). `EvalStratum` and `QueryClass` are the same union, so a case's
 * stratum is a valid gold `QueryClass`. PURE-CORE: the `classify` fn is injected (DIP).
 */
export async function collectClassifications(
  cases: readonly EvalCase[],
  classify: (question: string) => Promise<QueryClass>,
): Promise<RouterClassification[]> {
  const pairs: RouterClassification[] = [];
  for (const c of cases) {
    if (c.stratum === undefined) continue;
    pairs.push({ gold: c.stratum, predicted: await classify(c.question) });
  }
  return pairs;
}

/** Render the dated audit body — the mean±std verdict table + classifier accuracy + reproduction command. */
export function renderAudit(result: V8M1Result, dateLabel: string): string {
  const insufficient =
    result.flag === 'insufficient_runs'
      ? `\n> ⚠️ INSUFFICIENT RUNS: only ${result.runs} of ${MIN_RUNS} succeeded — the verdict is NOT a rigorous claim.\n`
      : '';
  const classifierLine =
    result.classifier !== undefined
      ? `\nRouter classifier accuracy (guardrail): ${(result.classifier.accuracy * 100).toFixed(1)}% over ${result.classifier.total} queries.\n`
      : '';
  return [
    `# ROADMAP-v8 M1 hypothesis test — ${dateLabel}`,
    '',
    `Successful runs: ${result.runs} (>=${MIN_RUNS} required for a rigorous verdict).`,
    insufficient,
    result.verdict.body,
    classifierLine,
    'Reproduce: `pnpm --filter looprag eval:v8-m1` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter looprag eval:v8-m1`).
// Impure composition root — requires a live pgvector + OpenAI at runtime. The
// core above is import-side-effect-free; heavy infra is deferred-imported here.
// ---------------------------------------------------------------------------

/** Rename a V8ScaleReport's per-stratum block into the aggregator's `{ [metric]: number }` shape for one run. */
function toPerStratumMetrics(report: {
  per_stratum: {
    local_fact: { recall_global: number; recall_vector: number };
    multi_hop: { recall_global: number; recall_vector: number };
    global_sensemaking: { global_hit_rate: number; vector_hit_rate: number };
  };
}): PerStratumMetrics {
  return {
    // The router path's `strategy:'global'` column is the router-auto-selected metric;
    // renamed to the *_router keys the verdict reads. Vector column stays *_vector.
    local_fact: {
      recall_router: report.per_stratum.local_fact.recall_global,
      recall_vector: report.per_stratum.local_fact.recall_vector,
    },
    multi_hop: {
      recall_router: report.per_stratum.multi_hop.recall_global,
      recall_vector: report.per_stratum.multi_hop.recall_vector,
    },
    global_sensemaking: {
      global_hit_rate_router: report.per_stratum.global_sensemaking.global_hit_rate,
      vector_hit_rate: report.per_stratum.global_sensemaking.vector_hit_rate,
    },
  };
}

async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  if (!process.env['OPENAI_API_KEY']) throw new Error('OPENAI_API_KEY is not set — the real run uses the real API.');

  const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { Pool } = await import('pg');
  const { makeId } = await import('../src/contract/_shared/id.js');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');
  const { createLlmQueryClassifier, routerPolicy } = await import('../src/domain/query-classifier/index.js');
  const { createGlobalRetriever, createVectorRetriever, createGraphRetriever, createHybridRetriever } = await import(
    '../src/domain/retrievers/index.js'
  );
  const { RetrieveParamsSchema } = await import('../src/contract/retrieval/retrieve-params.js');
  const { createOpenAILlmProvider } = await import('../src/domain/llm-providers/index.js');
  // Reuse the M0 harness ingest (Rule 9 — do not duplicate ~80 lines of ingest) + orchestrator.
  const { runV8ScaleEval, ingestV8Corpus } = await import('./run-v8-scale-eval.js');
  const { withLlmTimeout } = await import('./with-llm-timeout.js');
  const { fileURLToPath: toPath } = await import('node:url');

  type FactoidDataset = Parameters<typeof runV8ScaleEval>[0]['factoidDataset'];
  type EvalDatasetT = Parameters<typeof runV8ScaleEval>[0]['globalDataset'];
  interface Retriever {
    retrieve: (p: ReturnType<typeof RetrieveParamsSchema.parse>) => Promise<{ id: string; metadata?: Record<string, unknown> }[]>;
  }

  const factoidPath = toPath(new URL('./datasets/v8-scale/2wiki-slice.json', import.meta.url));
  const globalPath = toPath(new URL('./datasets/v8-scale/global-questions.json', import.meta.url));
  const loadJson = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

  const maxCases = Number.parseInt(process.env['V8_MAX_CASES'] ?? '', 10);
  const capCases = <D extends { cases: readonly unknown[] }>(d: D): D =>
    Number.isInteger(maxCases) && maxCases > 0 ? { ...d, cases: d.cases.slice(0, maxCases) } : d;
  const factoidDataset = capCases(loadJson<FactoidDataset>(factoidPath));
  const globalDataset = capCases(loadJson<EvalDatasetT>(globalPath));

  const runsN = Math.max(MIN_RUNS, Number.parseInt(process.env['V8_RUNS'] ?? '', 10) || MIN_RUNS);
  const llmTimeoutMs = Number.parseInt(process.env['V8_LLM_TIMEOUT_MS'] ?? '', 10);
  const timeoutMs = Number.isInteger(llmTimeoutMs) && llmTimeoutMs > 0 ? llmTimeoutMs : 30_000;

  const runOnce = async (i: number): Promise<PerStratumMetrics> => {
    const pool = new Pool({ connectionString: pgUri });
    const collectionId = makeId('col');
    try {
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
      await pool.query(
        `INSERT INTO collections (id, name, is_default, context_aware) VALUES ($1,$2,false,false) ON CONFLICT (id) DO NOTHING`,
        [collectionId, `v8-m1-run-${i}-${collectionId}`],
      );
      const embedder = createOpenAIEmbedder();
      // EC-1: the router path uses the v7-M2 PRODUCTION classifier (createLlmQueryClassifier), under the
      // M0-hardening LLM timeout — its per-class accuracy is the guardrail (classifierMetrics).
      const llmProvider = withLlmTimeout(createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! }), timeoutMs);
      const classifier = createLlmQueryClassifier(llmProvider);
      const global = createGlobalRetriever({ pool, embedder }) as Retriever;
      const vector = createVectorRetriever({ pool, embedder }) as Retriever;
      const graph = createGraphRetriever({ pool }) as Retriever;
      const hybrid = createHybridRetriever({ pool, embedder }) as Retriever;
      const subFor = (routed: string): Retriever =>
        routed === 'global' ? global : routed === 'graph' ? graph : routed === 'hybrid' ? hybrid : vector;

      const retrieveWith = async (question: string, sub: Retriever) => {
        const chunks = await sub.retrieve(RetrieveParamsSchema.parse({ query: question }));
        return chunks.map((c) => {
          const communityId = c.metadata?.['community_id'];
          return typeof communityId === 'string' ? { chunk_id: c.id, metadata: { community_id: communityId } } : { chunk_id: c.id };
        });
      };

      // The harness's 'global' column = the ROUTER-auto-selected path (classify → routerPolicy → sub);
      // the 'vector' column = always-vector. NOTE (H1): the classifier-accuracy guardrail is NOT
      // collected here — measuring it inside the retrieve closure double-counts (per strategy pass)
      // and cannot know the case's true stratum, so it was mislabeling every query as
      // `global_sensemaking`. The guardrail is now measured once over the unique cases below via
      // `collectClassifications` with each case's TRUE stratum as gold.
      const retrieve = async (question: string, strategy: 'global' | 'vector') => {
        if (strategy === 'vector') return retrieveWith(question, vector);
        let cls: QueryClass;
        try {
          cls = await classifier.classify(question);
        } catch {
          cls = 'local_fact';
        }
        return retrieveWith(question, subFor(routerPolicy(cls)));
      };

      // Fresh ingest per run (the D2 run-to-run variance source) via the reused M0 ingest.
      const report = await runV8ScaleEval({
        retrieve,
        factoidDataset,
        globalDataset,
        ingest: () => ingestV8Corpus({ pool, embedder, collectionId }),
      });
      return toPerStratumMetrics(report);
    } finally {
      await pool.end();
    }
  };

  // H1 fix: measure the classifier-accuracy guardrail ONCE over the UNIQUE eval cases, each labeled
  // with its TRUE stratum as gold (the datasets carry `stratum` on every case). A dedicated bounded
  // classifier at the composition root; the classify fn mirrors the router path's fallback (a failed
  // classify → 'local_fact') so the guardrail reflects the router's real behavior.
  const guardrailProvider = withLlmTimeout(
    createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY'] }),
    timeoutMs,
  );
  const guardrailClassifier = createLlmQueryClassifier(guardrailProvider);
  const classifyForGuardrail = async (question: string): Promise<QueryClass> => {
    try {
      return await guardrailClassifier.classify(question);
    } catch {
      return 'local_fact';
    }
  };
  const classifications = await collectClassifications(
    [...factoidDataset.cases, ...globalDataset.cases],
    classifyForGuardrail,
  );

  const result = await runV8M1({ runOnce, runs: runsN, classifications });

  const date = new Date().toISOString().slice(0, 10);
  const audit = renderAudit(result, date);
  // Repo-root .claude/ is 3 levels up from packages/core/eval/ (eval -> core -> packages -> root).
  const auditDir = toPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m1-hypothesis-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');
  process.stdout.write(`${audit}\nAudit written: ${auditPath}\n`);
}

// Guarded: only runs when invoked as a script, never on import (tests import the core).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
