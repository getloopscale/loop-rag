/**
 * ROADMAP-v8 M5 T3.1 — the per-level (level-0 vs all-levels) measurement DRIVER.
 *
 * Re-runs the v7-M4 hierarchical comparison at scale on the v8 corpus, on the gold-free community-hit
 * proxy: measure `global_l0` (production `c.level = 0`) vs `global_all` (the M5 `allLevels` knob) over
 * ≥3 runs, aggregate mean±std per level, and emit `computeM5Verdict` (CHANGE_TO_ALL_LEVELS vs
 * STAY_LEVEL_0). Production `c.level` policy changes ONLY on evidence (v7-M4 discipline).
 *
 * DIP (mirroring the M2 driver's `measureAt` seam): `runV8M5` takes an INJECTED `measureLevel(allLevels)`
 * so the multi-run aggregation + verdict are unit-testable with zero OpenAI/Postgres. A run that throws
 * is EXCLUDED (honest); < `runs` usable → `insufficient_runs` (no fabricated verdict).
 */
import { fileURLToPath } from 'node:url';

import { computeM5Verdict, renderM5Table } from '../src/domain/eval/index.js';
import type { M5VerdictResult, MeanStd } from '../src/domain/eval/index.js';

/** Injected deps (DIP). `measureLevel(allLevels)` runs ONE community-hit measurement at that level policy. */
export interface V8M5Deps {
  readonly measureLevel: (allLevels: boolean) => Promise<number>;
  /** Number of runs per level policy (≥ 3 for the DoD). */
  readonly runs: number;
  /** Sink for per-run error diagnostics (default: stderr). Injected for deterministic tests. */
  readonly onRunError?: (allLevels: boolean, run: number, err: unknown) => void;
}

export interface V8M5Result {
  readonly l0: MeanStd;
  readonly all: MeanStd;
  readonly runsL0: number;
  readonly runsAll: number;
  readonly flag?: 'insufficient_runs';
  readonly verdict: M5VerdictResult;
}

/** Population mean±std over the collected per-run community-hit values (std 0 for a single sample). */
function aggregate(values: readonly number[]): MeanStd {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

/** Collect `runs` community-hit measurements for one level policy; a throwing run is excluded (honest). */
async function collect(
  measureLevel: (allLevels: boolean) => Promise<number>,
  allLevels: boolean,
  runs: number,
  onRunError: (allLevels: boolean, run: number, err: unknown) => void,
): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    try {
      out.push(await measureLevel(allLevels));
    } catch (err) {
      onRunError(allLevels, i, err);
    }
  }
  return out;
}

/**
 * Sweep both level policies over `runs` runs, aggregate per level, compute the verdict. PURE-CORE
 * apart from the injected `measureLevel`.
 */
export async function runV8M5(deps: V8M5Deps): Promise<V8M5Result> {
  const onRunError =
    deps.onRunError ??
    ((allLevels: boolean, run: number, err: unknown): void => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`WARN v8-m5: ${allLevels ? 'all' : 'l0'} run ${run} excluded — ${msg}\n`);
    });

  const l0Vals = await collect(deps.measureLevel, false, deps.runs, onRunError);
  const allVals = await collect(deps.measureLevel, true, deps.runs, onRunError);
  const l0 = aggregate(l0Vals);
  const all = aggregate(allVals);
  const computed = computeM5Verdict(l0, all);
  const usableEnough = l0Vals.length >= deps.runs && allVals.length >= deps.runs;
  // DEBT-2: never leak a definitive CHANGE/STAY policy from an under-powered run — override the
  // verdict (and re-render its table so the audit text matches) to the INSUFFICIENT_RUNS sentinel so
  // no consumer (or the roadmap flip) can read a rigorous per-level decision from < `runs` usable
  // measurements. The means/delta still render for transparency.
  const verdict: M5VerdictResult = usableEnough
    ? computed
    : {
        ...computed,
        verdict: 'INSUFFICIENT_RUNS',
        table: renderM5Table(l0, all, computed.delta, computed.margin, 'INSUFFICIENT_RUNS'),
      };
  return {
    l0,
    all,
    runsL0: l0Vals.length,
    runsAll: allVals.length,
    ...(usableEnough ? {} : { flag: 'insufficient_runs' as const }),
    verdict,
  };
}

/** Render the dated per-level audit — the table + verdict + corpus-size context + reproduction. */
export function renderM5Audit(result: V8M5Result, dateLabel: string, sizeLabel: string): string {
  const insufficient =
    result.flag === 'insufficient_runs'
      ? `\n> ⚠️ INSUFFICIENT RUNS: l0=${result.runsL0}, all=${result.runsAll} usable — not a rigorous claim.\n`
      : '';
  return [
    `# ROADMAP-v8 M5 hierarchical-at-scale — level-0 vs all-levels — ${dateLabel}`,
    '',
    `Corpus size context: ${sizeLabel}. Runs per level: l0=${result.runsL0}, all=${result.runsAll}.`,
    insufficient,
    result.verdict.table,
    '',
    'Reproduce: `pnpm --filter looprag eval:v8-m5` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter looprag eval:v8-m5`).
// Impure composition root — real pgvector + OpenAI. Ingests the v8 corpus ONCE, then measures
// community-hit with the level-0 retriever and the all-levels retriever (only the `allLevels` flag
// differs — same corpus). Reuses the M1 measurement path (Rule 9).
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  if (!process.env['OPENAI_API_KEY']) throw new Error('OPENAI_API_KEY is not set — the real run uses the real API.');

  const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { Pool } = await import('pg');
  const { makeId } = await import('../src/contract/_shared/id.js');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');
  const { createGlobalRetriever, createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  const { RetrieveParamsSchema } = await import('../src/contract/retrieval/retrieve-params.js');
  const { communityReportHitRate } = await import('../src/domain/eval/index.js');
  const { runV8ScaleEval, ingestV8Corpus } = await import('./run-v8-scale-eval.js');
  const { fileURLToPath: toPath } = await import('node:url');

  type EvalDatasetT = Parameters<typeof runV8ScaleEval>[0]['globalDataset'];
  interface Retriever {
    retrieve: (p: ReturnType<typeof RetrieveParamsSchema.parse>) => Promise<{ id: string; metadata?: Record<string, unknown> }[]>;
  }
  const globalPath = toPath(new URL('./datasets/v8-scale/global-questions.json', import.meta.url));
  const globalDataset = JSON.parse(readFileSync(globalPath, 'utf8')) as EvalDatasetT;
  const runsN = Math.max(3, Number.parseInt(process.env['V8_RUNS'] ?? '', 10) || 3);

  // measureLevel(allLevels): a fresh ingest + a community-hit measurement with the chosen level policy.
  const measureLevel = async (allLevels: boolean): Promise<number> => {
    const pool = new Pool({ connectionString: pgUri });
    const collectionId = makeId('col');
    try {
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
      await pool.query(
        `INSERT INTO collections (id, name, is_default, context_aware) VALUES ($1,$2,false,false) ON CONFLICT (id) DO NOTHING`,
        [collectionId, `v8-m5-${allLevels ? 'all' : 'l0'}-${collectionId}`],
      );
      const embedder = createOpenAIEmbedder();
      const global = createGlobalRetriever({ pool, embedder, allLevels }) as Retriever;
      const vector = createVectorRetriever({ pool, embedder }) as Retriever;
      const toHit = (chunks: { id: string; metadata?: Record<string, unknown> }[]) =>
        chunks.map((c) => {
          const cid = c.metadata?.['community_id'];
          return typeof cid === 'string' ? { chunk_id: c.id, metadata: { community_id: cid } } : { chunk_id: c.id };
        });
      const retrieve = async (question: string, strategy: 'global' | 'vector') =>
        toHit(await (strategy === 'global' ? global : vector).retrieve(RetrieveParamsSchema.parse({ query: question })));
      const report = await runV8ScaleEval({
        retrieve,
        factoidDataset: { cases: [] },
        globalDataset,
        ingest: () => ingestV8Corpus({ pool, embedder, collectionId }),
      });
      return report.per_stratum.global_sensemaking.global_hit_rate;
    } finally {
      await pool.end();
    }
  };

  const result = await runV8M5({ measureLevel, runs: runsN });
  const date = new Date().toISOString().slice(0, 10);
  const audit = renderM5Audit(result, date, `V8_MAX_DOCS=${process.env['V8_MAX_DOCS'] ?? 'default'}`);
  const auditDir = toPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m5-hierarchical-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');
  void communityReportHitRate; // (re-exported for the metric; used inside runV8ScaleEval)
  process.stdout.write(`${audit}\nAudit written: ${auditPath}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
