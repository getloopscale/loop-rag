/* eslint-disable no-console -- CLI harness: verdict markers + diagnostics go to stdout/stderr by design */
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
import { createTiktokenTokenizer } from 'looprag/chunkers';
import { globby } from 'globby';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { createApp } from '../src/server/app.js';
import { isEnvFlagTrue } from '../src/graph-token-cap.js';
import { selectEmbedder } from '../src/server/providers/embedder-selection.js';
import { selectLlmProvider } from '../src/server/providers/llm-provider-selection.js';
import { JOB_NAMES, resolveQueue } from '../src/server/queue/queue.js';
import { createPostgresCheckpointsRepository } from '../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../src/server/store/documents-store-pg.js';
import { createJsonLogger } from '../src/server/shared/logger.js';
import { createIngestJobHandler, type IngestJobPayload } from '../src/worker.js';
import { buildDefaultStageExecutor } from '../src/worker-stage-executor.js';
import {
  createCommunityStore,
  createGraphStore,
  createHeuristicExtractor,
  createLlmGraphExtractor,
  extractionSha,
  DEFAULT_ENTITY_TYPES,
} from 'looprag/pipeline';

import { writeEvidence, type ScenarioResult, type EvidencePayload } from './_helpers/evidence.js';
import type { McpInvoker } from './_helpers/mcp-invoker.js';
import { buildScenarioContext, type ScenarioContext } from './_helpers/scenario-context.js';
import { isPgBoundSlug } from './_helpers/pg-bound-slugs.js';
import { detectRegressions } from './_helpers/regression.js';
import { computeGqsr, costPer1kChunks } from './_helpers/gqsr.js';
import { meteringEmbedder, meteringLlmProvider } from './metering.js';
import { costUsd, percentile } from './pricing.js';

/** Default LLM model name for cost pricing (matches selectLlmProvider's OpenAI default).
 * KNOWN LIMITATION (F-dom-2): the `LlmProvider` port has no `model` field (unlike
 * `Embedder`), so LLM cost is priced against this default regardless of a per-request
 * `GenerateOptions.model` override. Dormant for this ingest-only foundation (LLM
 * tokens = 0); a cost-attribution gap to close for the s004 answers scenario (expose
 * the model on the port OR thread it through). Embedding cost IS priced by the real
 * embedder's `.model`. */
const DEFAULT_LLM_MODEL = 'gpt-4o-mini';
/** Bounded teardown for pg-boss stop (EC-1) — never let a wedged stop hang the runner. */
const BOSS_STOP_TIMEOUT_MS = 5000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Stop a pg-boss instance with a bounded race (EC-1): a wedged graceful stop must
 * never hang the runner (protects the WARN-only always-exit-0 invariant). Returns
 * after `stop()` resolves OR `timeoutMs` elapses, whichever first; never throws.
 */
export async function boundedStop(
  boss: { stop: (opts: { graceful: boolean }) => Promise<unknown> },
  timeoutMs: number,
): Promise<void> {
  await Promise.race([
    Promise.resolve(boss.stop({ graceful: false })).catch(() => undefined),
    sleep(timeoutMs),
  ]);
}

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
  // Default: every scenario. `DOGFOOD_SCENARIO_GLOB` narrows the run to a subset (e.g.
  // `scenarios/s019-*/scenario.ts`) for targeted validation of a new scenario without paying
  // the full-catalog OpenAI cost. Regression comparison stays same-slice via SLICE_SLUG.
  const scenarioGlob = process.env['DOGFOOD_SCENARIO_GLOB'] ?? 'scenarios/s*/scenario.ts';
  const scenarioFiles = (await globby(scenarioGlob, { cwd: runnerDir })).sort();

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
  // dogfood-run-golden-rule § 3 hard cap #3: Postgres MUST be reachable — a dogfood on
  // real infra requires a real DB. Without LOOPKNOWLEDGE_PG_URI the app silently degrades to
  // in-memory stores, so CRUD scenarios pass in-memory while async-ingest endpoints 503
  // (no queue) — false confidence. Require it UNCONDITIONALLY (not just pg-bound slugs),
  // so a missing DB is a loud BLOCKED, never a silent in-memory pass. (`isPgBoundSlug`
  // retained for future slug-specific gating; the URI itself is always required.)
  void isPgBoundSlug;
  if (pgUri === undefined || pgUri === '') {
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_postgres_uri_missing'],
      scenarios_run: 0,
      regression_count: 0,
      reason: `LOOPKNOWLEDGE_PG_URI is not set — dogfood requires a real Postgres (golden-rule hard cap #3). The app would silently run in-memory (async-ingest endpoints 503). Export LOOPKNOWLEDGE_PG_URI or set it in .env.`,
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

  // r4-api-dogfood-live-foundation: with a real pool, createApp wires REAL auth
  // (resolveAuthVerifier → api-key DB lookup + legacy LOOPKNOWLEDGE_API_KEY bridge).
  // Ensure a known API key (legacy bridge → 'default' workspace) + seed the
  // default workspace/owner so authenticated scenarios AND the workspace_id FK
  // both resolve. Scenarios receive a pre-authenticated `fetch` (real Bearer auth
  // exercised end-to-end — honest, not bypassed). Mirrors the integration harness
  // `seedDefaultWorkspace` but over real HTTP with a real key.
  const dogfoodApiKey = process.env['LOOPKNOWLEDGE_API_KEY'] ?? 'dogfood-live-key';
  process.env['LOOPKNOWLEDGE_API_KEY'] = dogfoodApiKey;
  // ROADMAP-v7 (s019): dogfood the query router in its production posture — ON. The router
  // auto-selects a strategy only when the caller OMITS one (fail-closing to vector), so
  // enabling it is byte-compatible for scenarios that pass an explicit strategy; scenarios
  // that omit it exercise the router (which is the point). Forced on so a dev `.env` that
  // leaves it off does not silently skip the router surface (s019 dogfoods it). Value MUST be
  // '1' or 'true' — `isEnvFlagTrue` (graph-token-cap.ts) does NOT accept 'on'.
  process.env['LOOPKNOWLEDGE_QUERY_ROUTER'] = '1';
  if (pool !== undefined) {
    await pool.query(
      "INSERT INTO workspaces (id, name) VALUES ('default', 'Default Workspace') ON CONFLICT (id) DO NOTHING",
    );
    await pool.query(
      "INSERT INTO users (id, email, name) VALUES ('default-owner', 'owner@default.local', 'Default Owner') ON CONFLICT (id) DO NOTHING",
    );
    await pool.query(
      "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ('default', 'default-owner', 'owner') ON CONFLICT DO NOTHING",
    );
  }
  const authedFetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const headers = new Headers(init?.headers);
    if (!headers.has('authorization')) headers.set('authorization', `Bearer ${dogfoodApiKey}`);
    return fetch(input, { ...init, headers });
  }) as typeof fetch;

  // r4-api-dogfood-live-foundation: metering wrappers (ADR D2) — one shared
  // metering embedder across ingest (worker) + query (createApp), one metering
  // LLM for query/answer. They forward to the real OpenAI providers + accumulate
  // token usage read after the run for the cost ledger.
  const tokenizer = createTiktokenTokenizer();
  const meteredEmbedder = meteringEmbedder(selectEmbedder({ env: process.env }), tokenizer);
  const meteredLlm = meteringLlmProvider(selectLlmProvider({ env: process.env }));

  // Latency ledger (ADR D3/D4): capture each request's duration_ms from the
  // rc.31 observability log via an injected JSON logger sink.
  const latencies: number[] = [];
  const latencyLogger = createJsonLogger((line) => {
    try {
      const rec = JSON.parse(line) as { duration_ms?: number };
      if (typeof rec.duration_ms === 'number') latencies.push(rec.duration_ms);
    } catch {
      /* non-JSON log line — ignore */
    }
  });

  // Real IN-PROCESS pg-boss worker (ADR D1) — replaces the NO-OP fake queue.
  // POST /v1/documents/raw → 202 → worker ingests with REAL OpenAI embeddings.
  let boss: PgBoss | undefined;
  if (pool !== undefined) {
    boss = resolveQueue({ env: process.env, warn: () => undefined });
    if (boss !== undefined) {
      const workerLogger = {
        info: () => undefined,
        error: (obj: object, msg: string) => console.error(`[dogfood-worker] ${msg}`, obj),
      };
      try {
        await boss.start();
        await boss.createQueue(JOB_NAMES.INGEST_DOCUMENT);
        // Build a FRESH handler per job (see the concurrent worker below): each carries its own LLM
        // extractor + its own `extractionLastUsage` sink. `extract-stage.ts` documents that batchSize>1
        // MUST NOT share one extractor/usage-sink across concurrent docs (the last-write `onUsage` sink
        // would race), so the factory is invoked per job — never shared. Stores/pool are concurrency-safe
        // and stay shared. Construction is object-only (no I/O), cheap enough for the harness.
        const buildHandler = () => createIngestJobHandler({
          docsRepo: createPostgresDocumentsRepository(pool),
          checkpointsRepo: createPostgresCheckpointsRepository(pool),
          executeStage: buildDefaultStageExecutor({
            pool,
            env: process.env,
            logger: workerLogger,
            embedder: meteredEmbedder.embedder,
            // M22 (#99): the harness enables graph extraction so `strategy:'graph'` has
            // data (s015). Best-effort in the 'storing' stage; a dev default when unset.
            graphExtraction: true,
            graphStore: createGraphStore(pool),
            // ROADMAP-v6 M3 (s018): when LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1 the harness uses the
            // LLM extractor (+ cache + gleaning, mirror of worker.ts) so a real corpus forms
            // richer communities; else the heuristic default (s015/s017).
            ...(isEnvFlagTrue(process.env['LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM'])
              ? (() => {
                  const extractionLastUsage = { total: 0 };
                  const gleanings = Number(process.env['LOOPKNOWLEDGE_GRAPH_EXTRACTION_GLEANINGS'] ?? '1');
                  const provider = (process.env['LOOPKNOWLEDGE_LLM_PROVIDER'] ?? 'openai').toLowerCase();
                  // Fail-clear: log which extractor the harness selected so a mis-set flag is loud.
                  // Routed to console.error (stderr) — the runner's real diagnostic sink — NOT the
                  // silenced `workerLogger.info` no-op, so the selection is genuinely observable.
                  console.error('[dogfood-runner] LLM graph extractor selected', { extractor: 'llm', gleanings });
                  return {
                    extractor: createLlmGraphExtractor({
                      llmProvider: meteredLlm.llmProvider,
                      maxGleanings: Number.isInteger(gleanings) && gleanings >= 0 ? gleanings : 1,
                      onUsage: (u) => {
                        extractionLastUsage.total = u.totalTokens;
                      },
                    }),
                    graphExtractionLlm: true,
                    extractionCacheKey: (text: string) => extractionSha(text, DEFAULT_ENTITY_TYPES, `${provider}:g${gleanings}`),
                    extractionLastUsage,
                  };
                })()
              : { extractor: createHeuristicExtractor() }),
            // ROADMAP-v5 M3 (ADR-M3-1): also build M0 communities + M1 reports in the harness so
            // `strategy:'global'` (s017) has data to attempt a global answer. Reuses the metered
            // LLM + embedder so report cost flows through the ledger. Best-effort; off in prod
            // unless the flags are set, but always on in the dogfood harness (mirrors worker.ts).
            graphCommunities: true,
            communityStore: createCommunityStore(pool),
            graphCommunityReports: true,
            llmProvider: meteredLlm.llmProvider,
            reportEmbedder: meteredEmbedder.embedder,
          }),
          logger: workerLogger,
        });
        // Throughput: fetch a batch and process it CONCURRENTLY (Promise.all), polling every 1s.
        // pg-boss 10 has no `teamSize`; concurrency is batchSize + concurrent handling. NOTE: the
        // production worker (src/worker.ts) keeps intra-batch execution SEQUENTIAL on purpose (its
        // token-bucket backpressure + per-stage status re-fetch assume one doc at a time) and flags
        // Promise.all only as a future option pending that audit — this harness is NOT bound by the
        // prod token-bucket, so it opts into concurrency to drain the full-catalog backlog (a single
        // sequential worker made late scenarios' seeds time out). Each job gets its OWN handler via
        // buildHandler() (isolated extractor + usage sink), so the extract-stage.ts batchSize>1 MUST
        // is honored. Per-job try/catch preserves fail-loud; a rejected job retries the batch (the
        // ingest handler is idempotent on terminal status, so re-run siblings no-op).
        await boss.work<{ doc_id: string; workspace_id: string }>(
          JOB_NAMES.INGEST_DOCUMENT,
          { batchSize: 4, pollingIntervalSeconds: 1 },
          async (jobs) => {
            await Promise.all(
              jobs.map(async (job) => {
                const handler = buildHandler();
                try {
                  await handler({ id: job.id, data: job.data } as IngestJobPayload);
                } catch (err) {
                  console.error('[dogfood-worker] ingest job failed:', err instanceof Error ? err.stack ?? err.message : String(err));
                  throw err;
                }
              }),
            );
          },
        );
      } catch (err) {
        await boss.stop({ graceful: false }).catch(() => undefined);
        if (pool !== undefined) await pool.end();
        const v: VerdictJson = {
          verdict: 'DOGFOOD_BLOCKED',
          score_cap: 0,
          hard_caps_triggered: ['dogfood_run_queue_boot_failed'],
          scenarios_run: 0,
          regression_count: 0,
          reason: `pg-boss queue/worker boot failed: ${err instanceof Error ? err.message : String(err)}`,
        };
        _emitVerdict(v);
        return v;
      }
    }
  }

  const appOpts: Parameters<typeof createApp>[0] = {
    embedder: meteredEmbedder.embedder,
    llmProvider: meteredLlm.llmProvider,
    logger: latencyLogger,
  };
  if (pool !== undefined) appOpts.pool = pool;
  if (boss !== undefined) appOpts.queue = boss;
  // The dogfood suite fires many requests against a single per-key budget (each seed
  // polls GET /v1/documents/:id repeatedly). The per-key rate limiter is a real product
  // feature but NOT the subject under test in this functional suite — a burst of scenarios
  // would otherwise trip 429s non-deterministically for whichever scenarios run last. Raise
  // the ceiling for the harness unless the operator pinned LOOPKNOWLEDGE_RATE_LIMIT_RPM explicitly.
  if (process.env['LOOPKNOWLEDGE_RATE_LIMIT_RPM'] === undefined) appOpts.rateLimitRpm = 1_000_000;
  // Configure a connector credential vault for the harness so the connectors surface
  // (connect → list → sync → delete) can be exercised end-to-end via SDK/MCP (M21). The
  // fail-closed behavior (503 when no vault key) is separately proven in unit tests; here
  // the functional lifecycle is the subject. A fixed 32-byte dev key (never a real secret);
  // the operator can pin CONNECTOR_VAULT_KEY to override.
  if (process.env['CONNECTOR_VAULT_KEY'] === undefined) {
    appOpts.connectorVaultKey = '00000000000000000000000000000000000000000000000000000000000000aa';
  }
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

  // pg-boss teardown: BOUNDED (EC-1) — a wedged graceful stop must never hang
  // the runner (protects the WARN-only always-exit-0 invariant). Race the stop
  // against a timeout; the auto-run `process.exit(0)` is the final backstop.
  const stopBoss = async (): Promise<void> => {
    if (boss !== undefined) {
      await boundedStop(boss, BOSS_STOP_TIMEOUT_MS);
    }
  };

  // Pool teardown: AFTER closeServer drains + boss stops (so no in-flight
  // handler/worker tries to query an ended pool). Wrapped to ensure we always
  // attempt it, even when scenario.ts execution throws.
  // DF0: the multi-surface context's MCP invoker, disposed first in teardown so its
  // in-memory transport is released before the pool/boss stop (bounded, never hangs).
  let scenarioMcp: McpInvoker | undefined;
  const closePool = async (): Promise<void> => {
    if (scenarioMcp !== undefined) {
      try {
        await scenarioMcp.dispose();
      } catch {
        // best-effort — a wedged MCP dispose must never block the always-exit-0 runner.
      }
    }
    await stopBoss();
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

  // DF0 (T1.2): assemble the multi-surface context — real SDK + in-process MCP invoker.
  // A build failure here is a bounded BLOCKED, never a hang (plan Failure scenarios).
  let ctx: ScenarioContext;
  try {
    ctx = await buildScenarioContext({ baseUrl, fetch: authedFetch, apiKey: dogfoodApiKey });
    scenarioMcp = ctx.mcp;
  } catch {
    await closeServer();
    await closePool();
    const v: VerdictJson = {
      verdict: 'DOGFOOD_BLOCKED',
      score_cap: 0,
      hard_caps_triggered: ['dogfood_run_mcp_invoker_build_failed'],
      scenarios_run: 0,
      regression_count: 0,
      reason: 'multi-surface context (SDK/MCP) failed to build',
    };
    _emitVerdict(v);
    return v;
  }

  const results: ScenarioResult[] = [];
  try {
    for (const scenarioPath of scenarioFiles) {
      const absScenario = resolve(runnerDir, scenarioPath);
      const scenarioStarted = Date.now();
      try {
        const mod: { default: (ctx: ScenarioContext) => Promise<ScenarioResult> } = await import(absScenario);
        // DF0: scenarios receive { baseUrl, fetch (pre-auth Bearer), sdk, mcp } so a
        // journey can be dogfooded across HTTP + SDK + MCP. Backward-compatible: the
        // legacy scenarios destructure only { baseUrl, fetch }.
        const result = await mod.default(ctx);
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
    // r4-api-dogfood-live-foundation: REAL metrics ledger (ADR D3) — replaces
    // the placeholder zeros. Embedding tokens from the metering embedder (priced
    // by its model); LLM tokens from the metering LLM (priced by the default model).
    const embedUsage = meteredEmbedder.usage();
    const llmUsage = meteredLlm.usage();
    const tokensIn = embedUsage.tokensIn + llmUsage.promptTokens;
    const tokensOut = llmUsage.completionTokens;
    const cost =
      costUsd(embedUsage.tokensIn, 0, meteredEmbedder.embedder.model) +
      costUsd(llmUsage.promptTokens, llmUsage.completionTokens, DEFAULT_LLM_MODEL);
    // ROADMAP-v5 M3: aggregate the north-star GQSR + the cost-per-1k-chunks satellite from the
    // scenarios that reported global-query counts (honest ~0 today given M2's NO-GO).
    const globalQueries = results.reduce((a, r) => a + (r.global_queries ?? 0), 0);
    const globalAccepted = results.reduce((a, r) => a + (r.global_accepted ?? 0), 0);
    const chunksIngested = results.reduce((a, r) => a + (r.chunks_ingested ?? 0), 0);
    const { gqsr, gqsr_global_queries, gqsr_accepted } = computeGqsr(globalQueries, globalAccepted);
    const cost_per_1k_chunks = costPer1kChunks(cost, chunksIngested);
    const payload: EvidencePayload = {
      verdict,
      slice,
      results,
      regression,
      duration_ms: Date.now() - startedAt,
      openai_tokens_in: tokensIn,
      openai_tokens_out: tokensOut,
      openai_cost_usd: cost,
      latency_p50_ms: percentile(latencies, 50),
      latency_p95_ms: percentile(latencies, 95),
      gqsr,
      gqsr_global_queries,
      gqsr_accepted,
      cost_per_1k_chunks,
      chunks_ingested: chunksIngested,
      summary: `${results.length} scenario(s); ${passed} sub-case(s) passed, ${failed} failed; regression=${regression.new_failures.length}; gqsr=${gqsr.toFixed(2)} (${gqsr_accepted}/${gqsr_global_queries}); openai=$${cost.toFixed(8)} (${tokensIn}in/${tokensOut}out); p95=${percentile(latencies, 95)}ms`,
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
