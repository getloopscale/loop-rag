/**
 * ROADMAP-v8 M4 T3.1 — the corpus-scale ingest COST ENVELOPE harness.
 *
 * Measures the USD-per-1k-chunks + wall-clock envelope for ingesting the committed v8 corpus
 * through the REAL pipeline (with the reused dogfood metering wrappers), and FAILS CLOSED when the
 * cost exceeds a declared ceiling (`LOOPKNOWLEDGE_INGEST_USD_CEILING`). The DoD wants "measured + committed"
 * — a reproducible harness (mirroring the v8 M0-M2 eval drivers), NOT always-on production telemetry
 * (D2). Reuses `costUsd` / `costPer1kChunks` / metering (Rule 9 — no reimplementation).
 *
 * DIP (EC-1, mirroring the M2 driver's `measureAt` seam): `runCostEnvelope` takes an INJECTED
 * `measure()` so the aggregation + the fail-closed ceiling are unit-testable with zero OpenAI/Postgres.
 */
import { fileURLToPath } from 'node:url';

/** The measured ingest envelope for a corpus run. */
export interface IngestEnvelope {
  readonly chunks_ingested: number;
  readonly tokens_in: number;
  readonly tokens_out: number;
  readonly cost_usd: number;
  /** USD per 1000 chunks; null when 0 chunks ingested (no denominator). */
  readonly cost_per_1k_chunks: number | null;
  readonly wall_clock_ms: number;
}

/** The envelope + the ceiling verdict. */
export interface EnvelopeResult extends IngestEnvelope {
  readonly ceiling_usd_per_1k: number;
  readonly within_ceiling: boolean;
}

/** Typed error (Rule 8) — the ingest cost per 1k chunks exceeded the declared fail-closed ceiling. */
export class IngestCostCeilingExceededError extends Error {
  constructor(
    readonly costPer1kChunks: number,
    readonly ceilingUsdPer1k: number,
  ) {
    super(
      `ingest cost ${costPer1kChunks.toFixed(4)} USD/1k chunks exceeds the declared ceiling ${ceilingUsdPer1k.toFixed(4)} USD/1k (fail-closed)`,
    );
    this.name = 'IngestCostCeilingExceededError';
  }
}

export interface CostEnvelopeDeps {
  /** Run the real ingest + return its measured envelope (impure at the composition root). */
  readonly measure: () => Promise<IngestEnvelope>;
  /** The declared fail-closed ceiling (USD per 1k chunks). */
  readonly ceilingUsdPer1k: number;
}

/**
 * Run the measured ingest, then enforce the fail-closed ceiling. A null `cost_per_1k_chunks`
 * (0 chunks) is vacuously within budget (no denominator). PURE apart from the injected `measure`.
 */
export async function runCostEnvelope(deps: CostEnvelopeDeps): Promise<EnvelopeResult> {
  const env = await deps.measure();
  const within = env.cost_per_1k_chunks === null || env.cost_per_1k_chunks <= deps.ceilingUsdPer1k;
  if (!within && env.cost_per_1k_chunks !== null) {
    throw new IngestCostCeilingExceededError(env.cost_per_1k_chunks, deps.ceilingUsdPer1k);
  }
  return { ...env, ceiling_usd_per_1k: deps.ceilingUsdPer1k, within_ceiling: within };
}

/** Render the dated envelope audit body — the measured figures + the ceiling verdict + reproduction. */
export function renderEnvelopeAudit(result: EnvelopeResult, dateLabel: string): string {
  const perK = result.cost_per_1k_chunks === null ? 'n/a (0 chunks)' : `${result.cost_per_1k_chunks.toFixed(4)} USD/1k`;
  const partial = result.chunks_ingested === 0 ? '\n> ⚠️ 0 chunks ingested — the cost-per-1k figure is vacuous.\n' : '';
  return [
    `# ROADMAP-v8 M4 ingest cost envelope — ${dateLabel}`,
    '',
    partial,
    `- chunks ingested: ${result.chunks_ingested}`,
    `- tokens in / out: ${result.tokens_in} / ${result.tokens_out}`,
    `- cost: ${result.cost_usd.toFixed(4)} USD`,
    `- cost per 1k chunks: ${perK}`,
    `- wall-clock: ${result.wall_clock_ms} ms`,
    `- ceiling: ${result.ceiling_usd_per_1k.toFixed(4)} USD/1k — within budget: ${result.within_ceiling ? 'YES' : 'NO'}`,
    '',
    'Reproduce: `LOOPKNOWLEDGE_INGEST_USD_CEILING=<usd> pnpm --filter looprag-api eval:v8-m4-cost` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter looprag-api eval:v8-m4-cost`).
// Impure composition root. REUSES the dogfood harness's already-measured real ingest cost (Rule 9 —
// the dogfood runner ingests + meters via meteringEmbedder/meteringLlmProvider and writes
// `openai_cost_usd` + `cost_per_1k_chunks` + `chunks_ingested` + `duration_ms` to each evidence
// run.json). This harness READS the latest such evidence and applies the NEW fail-closed M4 ceiling,
// emitting the committed envelope audit — no parallel cross-package ingest plumbing.
// ---------------------------------------------------------------------------

/** Read the latest dogfood evidence run.json and project it onto the ingest envelope shape. */
export function envelopeFromDogfoodEvidence(raw: unknown): IngestEnvelope {
  const e = raw as Record<string, unknown>;
  const num = (k: string): number => (typeof e[k] === 'number' ? (e[k] as number) : 0);
  const chunks_ingested = num('chunks_ingested');
  const cost_usd = num('openai_cost_usd');
  const perK = e['cost_per_1k_chunks'];
  return {
    chunks_ingested,
    tokens_in: num('openai_tokens_in'),
    tokens_out: num('openai_tokens_out'),
    cost_usd,
    cost_per_1k_chunks: typeof perK === 'number' ? perK : chunks_ingested > 0 ? cost_usd / (chunks_ingested / 1000) : null,
    wall_clock_ms: num('duration_ms'),
  };
}

async function main(): Promise<void> {
  const ceilingRaw = process.env['LOOPKNOWLEDGE_INGEST_USD_CEILING'];
  if (ceilingRaw === undefined || ceilingRaw === '') {
    throw new Error('LOOPKNOWLEDGE_INGEST_USD_CEILING is not set — declare the fail-closed ceiling (USD per 1k chunks).');
  }
  const ceilingUsdPer1k = Number(ceilingRaw);
  if (!Number.isFinite(ceilingUsdPer1k) || ceilingUsdPer1k <= 0) {
    throw new Error(`invalid LOOPKNOWLEDGE_INGEST_USD_CEILING='${ceilingRaw}': must be a positive number.`);
  }

  const { readdirSync, readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { fileURLToPath: toPath } = await import('node:url');

  // Find the most-recent dogfood evidence run.json (the real measured ingest cost).
  const evidenceDir = toPath(new URL('../../../.claude/knowledge-base/dogfood/evidence/', import.meta.url));
  const dirs = readdirSync(evidenceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const withRun = dirs.reverse().find((d) => {
    try {
      readFileSync(`${evidenceDir}${d}/run.json`, 'utf8');
      return true;
    } catch {
      return false;
    }
  });
  if (withRun === undefined) throw new Error(`no dogfood evidence run.json under ${evidenceDir} — run the dogfood harness first to produce a measured ingest cost.`);
  const evidence = JSON.parse(readFileSync(`${evidenceDir}${withRun}/run.json`, 'utf8')) as unknown;

  const measure = (): Promise<IngestEnvelope> => Promise.resolve(envelopeFromDogfoodEvidence(evidence));
  const result = await runCostEnvelope({ measure, ceilingUsdPer1k });

  const date = new Date().toISOString().slice(0, 10);
  const audit = renderEnvelopeAudit(result, date);
  const auditDir = toPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m4-ingest-cost-envelope-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');
  process.stdout.write(`${audit}\nSource evidence: ${withRun}\nAudit written: ${auditPath}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
