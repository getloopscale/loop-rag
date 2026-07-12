/**
 * Evidence file writer for /dogfood-run.
 *
 * Writes a directory per run at:
 *   .claude/knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/
 * containing:
 *   run.json — structured per-scenario results + verdict
 *   run.md   — human-readable companion with YAML frontmatter satisfying
 *              dogfood-golden-rule § 5 (5 required fields) + dogfood-run
 *              extensions per dogfood-run-golden-rule § 5
 *
 * Pure I/O. No business logic. The verdict computation lives in runner.ts.
 *
 * Plan: dogfood-run v1.1 T3.1
 * ADR: D4 (extends dogfood-golden-rule § 5 without breaking the judge)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ScenarioResult {
  readonly id: string;
  readonly outcome: 'pass' | 'partial' | 'fail';
  readonly sub_cases: number;
  readonly passed: number;
  readonly failed: number;
  readonly duration_ms: number;
  readonly errors: readonly string[];
  /** ROADMAP-v5 M3: a scenario that exercises GLOBAL/aggregative queries reports how many it ran +
   * how many were ACCEPTED (provably-global, non-fallback). The runner sums these into the GQSR. */
  readonly global_queries?: number;
  readonly global_accepted?: number;
  /** ROADMAP-v5 M3: chunks this scenario ingested (the cost-per-1k-chunks denominator). */
  readonly chunks_ingested?: number;
}

export interface RegressionInfo {
  readonly baseline_evidence: string | null;
  readonly new_failures: readonly string[];
  readonly recovered: readonly string[];
}

export interface EvidencePayload {
  readonly verdict: 'DOGFOOD_PASS' | 'DOGFOOD_PASS_WITH_CAVEATS' | 'DOGFOOD_REGRESSION' | 'DOGFOOD_BLOCKED';
  readonly slice: string;
  readonly results: readonly ScenarioResult[];
  readonly regression: RegressionInfo;
  readonly duration_ms: number;
  readonly openai_tokens_in: number;
  readonly openai_tokens_out: number;
  readonly openai_cost_usd: number;
  /** r4-api-dogfood-live-foundation: whole-run request latency percentiles (ms).
   * Optional — older evidence files predate these fields. */
  readonly latency_p50_ms?: number;
  readonly latency_p95_ms?: number;
  /** ROADMAP-v5 M3 north-star: Global-Query Success Rate (accepted global answers / global queries).
   * Optional — older evidence predate it. Reads ~0 today (M2 NO-GO). */
  readonly gqsr?: number;
  readonly gqsr_global_queries?: number;
  readonly gqsr_accepted?: number;
  /** ROADMAP-v5 M3 satellite: cost per 1000 ingested chunks; null when nothing was ingested. */
  readonly cost_per_1k_chunks?: number | null;
  readonly chunks_ingested?: number;
  readonly summary: string;
}

const DOGFOOD_RUN_VERSION = '0.1.0';

function _projectRoot(): string {
  // runner.ts lives at packages/api/dogfood/runner.ts; this helper lives at
  // packages/api/dogfood/_helpers/evidence.ts — project root is 4 levels up.
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
}

export function timestampDir(slice: string, now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const yyyy = now.getUTCFullYear();
  const mm = pad(now.getUTCMonth() + 1);
  const dd = pad(now.getUTCDate());
  const hh = pad(now.getUTCHours());
  const mi = pad(now.getUTCMinutes());
  const ss = pad(now.getUTCSeconds());
  return `${yyyy}-${mm}-${dd}-${hh}${mi}${ss}-${slice}`;
}

export function buildFrontmatter(payload: EvidencePayload, dirName: string): string {
  // 5 required fields per dogfood-golden-rule § 5 — order matters for human readability
  const date = dirName.slice(0, 10); // YYYY-MM-DD prefix
  const outcomeFromVerdict = payload.verdict === 'DOGFOOD_PASS' ? 'pass'
    : payload.verdict === 'DOGFOOD_PASS_WITH_CAVEATS' ? 'partial'
    : 'fail';

  const required = [
    `scenario: rag-api-rest-e2e`,
    `date: ${date}`,
    `operator: dogfood-run`,
    `outcome: ${outcomeFromVerdict}`,
    `summary: ${JSON.stringify(payload.summary)}`,
  ];

  const extensions = [
    `dogfood_run_version: ${DOGFOOD_RUN_VERSION}`,
    `slice_invoked_from: ${payload.slice}`,
    `duration_ms: ${payload.duration_ms}`,
    `openai_tokens_in: ${payload.openai_tokens_in}`,
    `openai_tokens_out: ${payload.openai_tokens_out}`,
    // F-dom-3: 8-dp so sub-cent real costs (e.g. $0.00000132) are visibly non-zero
    // — distinguishable from the old dishonest hardcoded-zero placeholder.
    `openai_cost_usd: ${payload.openai_cost_usd.toFixed(8)}`,
    // F-dom-4: percentiles are over HTTP-request duration_ms (server-internal,
    // from the observability middleware) — they EXCLUDE worker-internal ingest/
    // embedding time (the in-process worker uses a separate logger).
    `latency_p50_ms: ${payload.latency_p50_ms ?? 0}`,
    `latency_p95_ms: ${payload.latency_p95_ms ?? 0}`,
    // ROADMAP-v5 M3: the GQSR north-star + cost-per-1k-chunks satellite. GQSR reads ~0 today
    // (M2 NO-GO) — an honest measurement of a not-yet-working capability, not a faked green.
    `gqsr: ${payload.gqsr ?? 0}`,
    `gqsr_global_queries: ${payload.gqsr_global_queries ?? 0}`,
    `gqsr_accepted: ${payload.gqsr_accepted ?? 0}`,
    `cost_per_1k_chunks: ${payload.cost_per_1k_chunks ?? 'null'}`,
    `chunks_ingested: ${payload.chunks_ingested ?? 0}`,
    `scenarios:`,
    ...payload.results.map((r) => [
      `  - id: ${r.id}`,
      `    sub_cases: ${r.sub_cases}`,
      `    passed: ${r.passed}`,
      `    failed: ${r.failed}`,
      `    duration_ms: ${r.duration_ms}`,
    ].join('\n')),
    `regression_vs_last_run:`,
    `  baseline_evidence: ${payload.regression.baseline_evidence ?? 'null'}`,
    `  new_failures: [${payload.regression.new_failures.map((s) => JSON.stringify(s)).join(', ')}]`,
    `  recovered: [${payload.regression.recovered.map((s) => JSON.stringify(s)).join(', ')}]`,
  ];

  return `---\n${required.join('\n')}\n\n# dogfood-run extensions (judge ignores unknown keys)\n${extensions.join('\n')}\n---\n`;
}

export function buildRunMd(payload: EvidencePayload, dirName: string): string {
  const fm = buildFrontmatter(payload, dirName);
  const body = [
    ``,
    `# dogfood-run report — ${payload.slice}`,
    ``,
    `**Verdict:** ${payload.verdict}`,
    `**Duration:** ${payload.duration_ms}ms`,
    `**Scenarios:** ${payload.results.length}`,
    ``,
    `## Per-scenario results`,
    ``,
    ...payload.results.flatMap((r) => [
      `### ${r.id} — ${r.outcome}`,
      `- Sub-cases: ${r.sub_cases} (passed: ${r.passed}, failed: ${r.failed})`,
      `- Duration: ${r.duration_ms}ms`,
      ...((r.errors ?? []).length > 0 ? [`- Errors:`, ...(r.errors ?? []).map((e) => `  - ${e}`)] : []),
      ``,
    ]),
    `## Regression`,
    ``,
    `- Baseline: ${payload.regression.baseline_evidence ?? '(none — first run for this slice)'}`,
    `- New failures: ${payload.regression.new_failures.length}`,
    `- Recovered: ${payload.regression.recovered.length}`,
    ``,
  ];
  return fm + body.join('\n');
}

export async function writeEvidence(payload: EvidencePayload, opts?: { projectRoot?: string; now?: Date }): Promise<{ dir: string; runJson: string; runMd: string }> {
  const root = opts?.projectRoot ?? _projectRoot();
  const dirName = timestampDir(payload.slice, opts?.now);
  const dir = resolve(root, '.claude', 'knowledge-base', 'dogfood', 'evidence', dirName);
  await mkdir(dir, { recursive: true });

  const runJsonPath = resolve(dir, 'run.json');
  const runMdPath = resolve(dir, 'run.md');

  await writeFile(runJsonPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  await writeFile(runMdPath, buildRunMd(payload, dirName), 'utf-8');

  return { dir, runJson: runJsonPath, runMd: runMdPath };
}
