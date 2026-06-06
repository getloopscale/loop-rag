/**
 * /dogfood-run runner entrypoint.
 *
 * Boots looprag-api on a kernel-assigned port (PORT=0), glob-discovers
 * scenarios under packages/api/dogfood/scenarios/s*\/scenario.ts, invokes
 * each, detects regressions, writes evidence file, emits verdict JSON.
 *
 * WARN-only invariant (LOCKED per dogfood-run-golden-rule § 4):
 *   ALWAYS exits with code 0. The shell exit code is reserved for
 *   "the runner itself crashed", NOT for "scenarios failed/regressed".
 *
 * Plan: dogfood-run v1.1 T3.1
 * ADRs: D1 (real HTTP), D3 (port 0), D4 (evidence frontmatter),
 *       D6 (WARN-but-continue), D7 (globby)
 * ECs absorbed: EC-2 (globby cwd via import.meta.url),
 *               EC-3 (regression same-slice only via SLICE_SLUG),
 *               EC-5 (DOGFOOD_WRITE_EVIDENCE env, not CLI flag)
 */
import { serve } from '@hono/node-server';
import { globby } from 'globby';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

import { createApp } from '../src/server/app.js';

import { writeEvidence, type ScenarioResult, type EvidencePayload } from './_helpers/evidence.js';
import { isPgBoundSlug, requiresFakeQueue } from './_helpers/pg-bound-slugs.js';
import { detectRegressions } from './_helpers/regression.js';

const VERDICT_BEGIN = '=== DOGFOOD-RUN VERDICT ===';
const VERDICT_END = '=== END VERDICT ===';

interface VerdictJson {
  verdict: 'DOGFOOD_PASS' | 'DOGFOOD_PASS_WITH_CAVEATS' | 'DOGFOOD_REGRESSION' | 'DOGFOOD_BLOCKED';
  score_cap: 0 | 49 | 89 | 100;
  hard_caps_triggered: string[];
  scenarios_run: number;
  regression_count: number;
  reason?: string;
}

function _emitVerdict(v: VerdictJson, log: (msg: string) => void = console.log): void {
  log(VERDICT_BEGIN);
  log(JSON.stringify(v));
  log(VERDICT_END);
}

function _computeVerdict(results: readonly ScenarioResult[], regression: { new_failures: readonly string[]; recovered: readonly string[] }): VerdictJson['verdict'] {
  if (regression.new_failures.length > 0) return 'DOGFOOD_REGRESSION';
  const anyFail = results.some((r) => r.outcome === 'fail');
  if (anyFail) return 'DOGFOOD_REGRESSION';
  const anyPartial = results.some((r) => r.outcome === 'partial');
  if (anyPartial) return 'DOGFOOD_PASS_WITH_CAVEATS';
  return 'DOGFOOD_PASS';
}

function _capForVerdict(v: VerdictJson['verdict']): VerdictJson['score_cap'] {
  if (v === 'DOGFOOD_PASS') return 100;
  if (v === 'DOGFOOD_PASS_WITH_CAVEATS') return 89;
  if (v === 'DOGFOOD_REGRESSION') return 49;
  return 0; // BLOCKED
}

export interface RunnerOptions {
  readonly slice?: string;
  readonly writeEvidence?: boolean;
  readonly projectRoot?: string;
}

export async function runDogfood(opts: RunnerOptions = {}): Promise<VerdictJson> {
  const slice = opts.slice ?? process.env['SLICE_SLUG'] ?? 'unscoped';
  const shouldWriteEvidence = opts.writeEvidence ?? (process.env['DOGFOOD_WRITE_EVIDENCE'] !== '0');

  // Preflight: OPENAI_API_KEY required per golden rule § 3 hard cap #2
  if (!process.env['OPENAI_API_KEY']) {
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_openai_key_missing'],
      scenarios_run: 0,
      regression_count: 0,
      reason: 'OPENAI_API_KEY not set in process env',
    };
    _emitVerdict(v);
    return v;
  }

  // EC-2 absorbed: glob cwd is THIS file's dir (runner.ts) — NOT process.cwd()
  // which would be packages/api/ under pnpm --filter
  const runnerDir = dirname(fileURLToPath(import.meta.url));
  const scenarioFiles = (await globby('scenarios/s*/scenario.ts', { cwd: runnerDir })).sort();

  if (scenarioFiles.length === 0) {
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_no_scenarios'],
      scenarios_run: 0,
      regression_count: 0,
      reason: 'no scenarios found at packages/api/dogfood/scenarios/s*/scenario.ts',
    };
    _emitVerdict(v);
    return v;
  }

  // H6 absorbed (F-dom-1): preflight DOGFOOD_BLOCKED when slice signals
  // pg-mode but LOOPKNOWLEDGE_PG_URI was not propagated to the runner subprocess.
  // Without this, the runner would silently boot in-memory and sub-case 9
  // would fail-fast with a hard error, polluting the regression baseline
  // with a false-positive DOGFOOD_REGRESSION.
  //
  // The set of pg-bound slugs is intentionally explicit (vs heuristic) so
  // operator typos surface quickly; expand by editing _helpers/pg-bound-slugs.ts
  // when R4.1.3+ pg slices land (F-arch-pass2-7 absorbed: shared SoT).
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (isPgBoundSlug(slice) && (pgUri === undefined || pgUri === '')) {
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_postgres_uri_missing'],
      scenarios_run: 0,
      regression_count: 0,
      reason: `SLICE_SLUG=${slice} requires LOOPKNOWLEDGE_PG_URI; env was not propagated to runner subprocess. Likely cause: df_invoke.py or run_validation.py did not forward the env var. Re-run with LOOPKNOWLEDGE_PG_URI exported or set via .env.`,
    };
    _emitVerdict(v);
    return v;
  }

  // H8 absorbed (F-arch-2 / F-dom-2): pool injection is driven by
  // LOOPKNOWLEDGE_PG_URI presence, NOT by slice slug. The slice-slug coupling
  // forced every new pg-bound slice to edit runner.ts (OCP violation).
  // The slug gate above (PG_BOUND_SLUGS) only governs the BLOCKED
  // preflight assertion — pool injection itself is generic.
  //
  // Per ADR D4 the runner owns the pool lifecycle (end() in finally
  // AFTER closeServer drains).
  const pool = pgUri === undefined || pgUri === '' ? undefined : new Pool({ connectionString: pgUri });

  // R4.1.3 T5.2: when slice is in PG_BOUND_SLUGS AND requires the queue
  // (currently r4-api-documents — extended via the predicate function),
  // inject a NO-OP fake queue. Drives /v1/documents POSTs to 202 instead
  // of 503. Full worker subprocess + real pg-boss roundtrip is deferred
  // to backlog `r4-api-dogfood-worker-subprocess`.
  // F-arch-7 fix: replaces hard-coded `slice === 'r4-api-documents'`
  // (OCP violation that PG_BOUND_SLUGS extraction was meant to prevent).
  const fakeQueueForDocs = isPgBoundSlug(slice) && requiresFakeQueue(slice) && pool !== undefined ? {
    send: () => Promise.resolve('fake-job-id'),
    stop: () => Promise.resolve(),
    cancel: () => Promise.resolve(),
  } as unknown as import('pg-boss').default : undefined;

  const appOpts: Parameters<typeof createApp>[0] = {};
  if (pool !== undefined) appOpts.pool = pool;
  if (fakeQueueForDocs !== undefined) appOpts.queue = fakeQueueForDocs;
  const app = createApp(appOpts);
  const startedAt = Date.now();

  // Boot real HTTP server on port 0 (kernel-assigned per ADR D3)
  const server = await new Promise<ReturnType<typeof serve>>((resolveServer) => {
    const s = serve({ fetch: app.fetch, port: 0 }, () => {
      resolveServer(s);
    });
  });

  // F-dom-2 absorbed: wrap server.close() in an awaitable Promise so the
  // teardown actually drains before we proceed. Fire-and-forget close leaks
  // file descriptors between back-to-back runner invocations.
  const closeServer = async (): Promise<void> => {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  };

  // Pool teardown: AFTER closeServer drains (so no in-flight handler tries
  // to query an ended pool). Wrapped to ensure we always attempt it, even
  // when scenario.ts execution throws.
  const closePool = async (): Promise<void> => {
    if (pool !== undefined) {
      await pool.end();
    }
  };

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await closeServer();
    await closePool();
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_server_boot_timeout'],
      scenarios_run: 0,
      regression_count: 0,
      reason: 'server bound but address() returned non-AddressInfo',
    };
    _emitVerdict(v);
    return v;
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const results: ScenarioResult[] = [];
  try {
    for (const scenarioPath of scenarioFiles) {
      const absScenario = resolve(runnerDir, scenarioPath);
      const scenarioStarted = Date.now();
      try {
        const mod: { default: (ctx: { baseUrl: string; fetch: typeof fetch }) => Promise<ScenarioResult> }
          = await import(absScenario);
        const result = await mod.default({ baseUrl, fetch });
        results.push(result);
      } catch (err) {
        results.push({
          id: scenarioPath,
          outcome: 'fail',
          sub_cases: 0,
          passed: 0,
          failed: 0,
          duration_ms: Date.now() - scenarioStarted,
          errors: [`scenario import/execution error: ${err instanceof Error ? err.message : String(err)}`],
        });
      }
    }
  } finally {
    await closeServer();
    await closePool();
  }

  const regression = await detectRegressions(slice, results, { projectRoot: opts.projectRoot });
  const verdict = _computeVerdict(results, regression);

  if (shouldWriteEvidence) {
    const passed = results.reduce((a, r) => a + r.passed, 0);
    const failed = results.reduce((a, r) => a + r.failed, 0);
    const payload: EvidencePayload = {
      verdict,
      slice,
      results,
      regression,
      duration_ms: Date.now() - startedAt,
      openai_tokens_in: 0,
      openai_tokens_out: 0,
      openai_cost_usd: 0,
      summary: `${results.length} scenario(s); ${passed} sub-case(s) passed, ${failed} failed; regression=${regression.new_failures.length}`,
    };
    await writeEvidence(payload, { projectRoot: opts.projectRoot });
  }

  const v: VerdictJson = {
    verdict,
    score_cap: _capForVerdict(verdict),
    hard_caps_triggered: verdict === 'DOGFOOD_REGRESSION' && regression.new_failures.length > 0 ? ['dogfood_run_scenario_regression'] : [],
    scenarios_run: results.length,
    regression_count: regression.new_failures.length,
  };
  _emitVerdict(v);
  return v;
}

// Auto-run when invoked directly (not when imported in tests)
const isDirectInvocation = fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '');
if (isDirectInvocation) {
  runDogfood()
    .catch((err: unknown) => {
      // Even on runner crash, emit a verdict for the consumer to read.
      _emitVerdict({
        verdict: 'DOGFOOD_BLOCKED',
        score_cap: 0,
        hard_caps_triggered: ['dogfood_run_runner_crashed'],
        scenarios_run: 0,
        regression_count: 0,
        reason: `runner crashed: ${err instanceof Error ? err.message : String(err)}`,
      });
    })
    .finally(() => {
      // WARN-only invariant: ALWAYS exit 0 (golden rule § 4)
      process.exit(0);
    });
}
