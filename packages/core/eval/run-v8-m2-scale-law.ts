/**
 * ROADMAP-v8 M2 T2.1 — the scale-law sweep DRIVER.
 *
 * Turns the v7 reopen trigger ("a larger corpus") into a measured threshold: sweep
 * the M1 hypothesis measurement at N/2N/4N corpus sizes, collect each size's global
 * advantage (router-global community-hit − vector community-hit, the M1 metric per
 * plan D3), fit the advantage-vs-size curve (`computeScaleCurve`, T1.1), and emit
 * the crossover threshold T (or an honest none). Repeatable from
 * `pnpm --filter looprag eval:v8-m2`.
 *
 * DIP (EC-1, `rules/architecture.md § 2`, mirroring `runV8M1`'s `runOnce` seam):
 * `runV8M2` takes an INJECTED `measureAt(size)` so the sweep + fit + threshold are
 * unit-testable with zero OpenAI/Postgres (the integration test injects a fake
 * `measureAt`). The thin `main()` is the impure composition root: for each size it
 * sets `V8_MAX_DOCS`, runs `runV8M1` (>=3 runs, seeded sub-sampling), reads the
 * advantage from `computeM1Verdict`, feeds the collected points into
 * `computeScaleCurve`, and writes a dated audit + a committed curve artifact.
 *
 * Honesty (Rule 3): a size whose measurement throws (ingest/extraction failure, or
 * an M1 `insufficient_runs` flag surfaced as a throw at the composition root) is
 * EXCLUDED from the curve (never imputed); fewer than 2 usable sizes → the pure
 * `computeScaleCurve` returns a null fit + an "insufficient/degenerate points" note
 * — it does NOT fabricate a confident crossover T.
 */
import { fileURLToPath } from 'node:url';

import { computeScaleCurve } from '../src/domain/eval/index.js';
import type { AggregatedStrata, PerStratumMetrics, ScaleCurveResult, ScalePointAdvantage } from '../src/domain/eval/index.js';

/** The two aggregated `global_sensemaking` std keys combined into the advantage std. */
const ROUTER_HIT_STD_KEY = 'global_hit_rate_router';
const VECTOR_HIT_STD_KEY = 'vector_hit_rate';

/**
 * Combine the router + vector aggregated global-hit stds into the advantage std.
 * Independent approximation: `std(router − vector) ≈ sqrt(stdRouter² + stdVector²)`. This is
 * DELIBERATELY conservative — the two paths share the per-run ingest (paired, positively
 * correlated), so it OVER-states uncertainty; it feeds neither the fit nor the crossover
 * (display-only). A missing stratum / missing key defaults its std to 0 — legitimate for a
 * single-successful-run stratum (population std of one sample IS 0). Pure + testable (closes the
 * previously real-sweep-only, untested error-propagation calc). Keys are named constants so a
 * rename breaks the unit test rather than fail-silently reading `undefined → 0`.
 */
export function combineAdvantageStd(aggregated: AggregatedStrata): number {
  const gs = aggregated['global_sensemaking'];
  const stdRouter = gs?.[ROUTER_HIT_STD_KEY]?.std ?? 0;
  const stdVector = gs?.[VECTOR_HIT_STD_KEY]?.std ?? 0;
  return Math.sqrt(stdRouter ** 2 + stdVector ** 2);
}

/** The default N/2N/4N doubling ladder — small bounded sizes so 3 sizes × ≥3 runs stays feasible (plan D1). */
export const DEFAULT_V8_M2_SIZES: readonly number[] = [4, 8, 16];

/** One size's measured global advantage (router − vector community-hit), mean±std over ≥3 runs. */
export interface SizeAdvantage {
  readonly advantageMean: number;
  readonly advantageStd: number;
}

/** Injected deps (DIP). `measureAt(size)` runs the M1 measurement at one size (impure at the composition root). */
export interface V8M2Deps {
  /** Measure the global advantage at one corpus size → mean±std over ≥3 runs. Throwing excludes the size honestly. */
  readonly measureAt: (size: number) => Promise<SizeAdvantage>;
  /** The corpus sizes to sweep (the N/2N/4N ladder). */
  readonly sizes: readonly number[];
  /** Sink for per-size error diagnostics (default: stderr). Injected for deterministic tests. */
  readonly onSizeError?: (size: number, err: unknown) => void;
}

/** The driver result: the collected (size, advantage) points + the fitted curve + crossover threshold. */
export interface V8M2Result {
  readonly points: readonly ScalePointAdvantage[];
  readonly curve: ScaleCurveResult;
}

/**
 * Sweep the injected `measureAt` seam over the sizes, collect the (size, advantage)
 * points, and fit the scale-law curve. A size whose measurement throws is excluded
 * (honest). PURE-CORE apart from the injected `measureAt`: the fit + threshold are
 * the pure Phase-1 piece.
 */
export async function runV8M2(deps: V8M2Deps): Promise<V8M2Result> {
  const onSizeError =
    deps.onSizeError ??
    ((size: number, err: unknown): void => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`WARN v8-m2: size ${size} excluded — ${msg}\n`);
    });

  const points: ScalePointAdvantage[] = [];
  for (const size of deps.sizes) {
    try {
      const { advantageMean, advantageStd } = await deps.measureAt(size);
      points.push({ size, advantageMean, advantageStd });
    } catch (err) {
      onSizeError(size, err);
    }
  }

  const curve = computeScaleCurve(points);
  return { points, curve };
}

/** Render the dated audit body — the sizes/advantage table + fit + r² + threshold T + reproduction command. */
export function renderAudit(result: V8M2Result, dateLabel: string): string {
  const insufficient =
    result.points.length < 2
      ? `\n> ⚠️ INSUFFICIENT SIZES: only ${result.points.length} usable size(s) — the curve is NOT a rigorous claim (need ≥2 to fit).\n`
      : '';
  return [
    `# ROADMAP-v8 M2 scale-law — global-advantage vs corpus size — ${dateLabel}`,
    '',
    `Usable sizes: ${result.points.length} (≥2 required to fit; ≥3 for the DoD sweep).`,
    insufficient,
    result.curve.body,
    'Reproduce: `pnpm --filter looprag eval:v8-m2` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY; sizes via V8_M2_SIZES).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter looprag eval:v8-m2`).
// Impure composition root — requires a live pgvector + OpenAI at runtime. The
// core above is import-side-effect-free; heavy infra is deferred-imported here.
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  if (!process.env['OPENAI_API_KEY']) throw new Error('OPENAI_API_KEY is not set — the real run uses the real API.');

  const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { Pool } = await import('pg');
  const { makeId } = await import('../src/contract/_shared/id.js');
  const { runV8M1 } = await import('./run-v8-m1-hypothesis.js');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');
  const { createLlmQueryClassifier, routerPolicy } = await import('../src/domain/query-classifier/index.js');
  const { createGlobalRetriever, createVectorRetriever, createGraphRetriever, createHybridRetriever } = await import(
    '../src/domain/retrievers/index.js'
  );
  const { RetrieveParamsSchema } = await import('../src/contract/retrieval/retrieve-params.js');
  const { createOpenAILlmProvider } = await import('../src/domain/llm-providers/index.js');
  // Reuse the M0 harness ingest + orchestrator (Rule 9 — do not duplicate the ~80-line ingest).
  const { runV8ScaleEval, ingestV8Corpus } = await import('./run-v8-scale-eval.js');
  const { withLlmTimeout } = await import('./with-llm-timeout.js');
  const { fileURLToPath: toPath } = await import('node:url');

  type FactoidDataset = Parameters<typeof runV8ScaleEval>[0]['factoidDataset'];
  type EvalDatasetT = Parameters<typeof runV8ScaleEval>[0]['globalDataset'];
  type QueryClass = Parameters<typeof routerPolicy>[0];
  interface Retriever {
    retrieve: (p: ReturnType<typeof RetrieveParamsSchema.parse>) => Promise<{ id: string; metadata?: Record<string, unknown> }[]>;
  }

  const factoidPath = toPath(new URL('./datasets/v8-scale/2wiki-slice.json', import.meta.url));
  const globalPath = toPath(new URL('./datasets/v8-scale/global-questions.json', import.meta.url));
  const loadJson = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
  const factoidDataset = loadJson<FactoidDataset>(factoidPath);
  const globalDataset = loadJson<EvalDatasetT>(globalPath);

  const runsN = Math.max(3, Number.parseInt(process.env['V8_RUNS'] ?? '', 10) || 3);
  const llmTimeoutMs = Number.parseInt(process.env['V8_LLM_TIMEOUT_MS'] ?? '', 10);
  const timeoutMs = Number.isInteger(llmTimeoutMs) && llmTimeoutMs > 0 ? llmTimeoutMs : 30_000;

  // Sizes ladder: N/2N/4N (default 4/8/16), overridable via V8_M2_SIZES="4,8,16".
  const sizesEnv = process.env['V8_M2_SIZES'];
  const sizes =
    sizesEnv !== undefined && sizesEnv.trim() !== ''
      ? sizesEnv.split(',').map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0)
      : [...DEFAULT_V8_M2_SIZES];
  if (sizes.length < 2) throw new Error(`V8_M2_SIZES must declare ≥2 positive sizes (got: ${sizesEnv ?? 'default'}).`);

  // measureAt(size): set V8_MAX_DOCS=size (the M0 ingest reads it — a deterministic seeded prefix
  // sub-sample of the committed corpus, so SIZE is the only variable), run the M1 measurement
  // (≥3 runs, router-auto-selected vs always-vector), and read the advantage from the M1 verdict.
  const measureAt = async (size: number): Promise<SizeAdvantage> => {
    process.env['V8_MAX_DOCS'] = String(size);

    const runOnce = async (): Promise<PerStratumMetrics> => {
      const pool = new Pool({ connectionString: pgUri });
      const collectionId = makeId('col');
      try {
        await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
        await pool.query(
          `INSERT INTO collections (id, name, is_default, context_aware) VALUES ($1,$2,false,false) ON CONFLICT (id) DO NOTHING`,
          [collectionId, `v8-m2-size-${size}-${collectionId}`],
        );
        const embedder = createOpenAIEmbedder();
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

        const report = await runV8ScaleEval({
          retrieve,
          factoidDataset,
          globalDataset,
          ingest: () => ingestV8Corpus({ pool, embedder, collectionId }),
        });
        return {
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
      } finally {
        await pool.end();
      }
    };

    const result = await runV8M1({ runOnce, runs: runsN });
    if (result.flag === 'insufficient_runs') {
      throw new Error(`size ${size}: only ${result.runs} of ${runsN} runs succeeded (insufficient_runs)`);
    }
    const { globalHitRouter, globalHitVector } = result.verdict;
    return {
      advantageMean: globalHitRouter - globalHitVector,
      advantageStd: combineAdvantageStd(result.aggregated),
    };
  };

  const result = await runV8M2({ measureAt, sizes });

  const date = new Date().toISOString().slice(0, 10);
  const audit = renderAudit(result, date);
  // Repo-root .claude/ is 3 levels up from packages/core/eval/ (eval -> core -> packages -> root).
  const auditDir = toPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m2-scale-law-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');

  // Committed curve artifact (JSON) — the reproducible evidence next to the M0 datasets.
  const artifactDir = toPath(new URL('./datasets/v8-scale/', import.meta.url));
  mkdirSync(artifactDir, { recursive: true });
  const artifactPath = `${artifactDir}v8-m2-scale-curve-${date}.json`;
  writeFileSync(
    artifactPath,
    `${JSON.stringify(
      {
        date,
        sizes,
        points: result.points,
        fit: result.curve.fit,
        rSquared: result.curve.rSquared,
        crossoverThreshold: result.curve.crossoverThreshold,
        note: result.curve.note,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  process.stdout.write(`${audit}\nAudit written: ${auditPath}\nArtifact written: ${artifactPath}\n`);
}

// Guarded: only runs when invoked as a script, never on import (tests import the core).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
