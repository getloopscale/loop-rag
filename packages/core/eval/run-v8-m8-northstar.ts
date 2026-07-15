/**
 * ROADMAP-v8 M8 T2.1 — the north-star verdict DRIVER.
 *
 * Aggregates the committed v8 evidence into the north-star verdict (ADR-M8-2 — computed, not hand-tallied):
 * reads M2's scale curve (advantage slope + whether advantage is positive) + the v7-M7 gold recall, feeds
 * them to the pure `computeNorthStarVerdict` with `answerQualityConfirmed=false` (the decisive gate is
 * unresolved), and renders the dated north-star audit with the M0–M7 story + the corpus-size / margin /
 * regression status.
 *
 * DIP (mirroring runV8M6): `runV8M8` takes INJECTED inputs so the verdict + audit are unit-testable with
 * zero disk/OpenAI. The thin `main()` reads the M2 curve JSON off disk and writes the dated audit.
 *
 * Honesty (Rule 3): the verdict is INCONCLUSIVE, NOT a triumphant MET — the proxy supports global at scale
 * but is coverage-not-quality (M5) and gold recall favors vector (v7-M7); production stays UNCHANGED.
 */
import { fileURLToPath } from 'node:url';

import { computeNorthStarVerdict } from '../src/domain/eval/index.js';
import type { NorthStarResult } from '../src/domain/eval/index.js';

export interface M8Curve {
  readonly points: readonly { readonly size: number; readonly advantageMean: number }[];
  readonly fit: { readonly slope: number; readonly intercept: number; readonly r2: number };
  readonly crossoverThreshold: number | null;
}

export interface M8Recall {
  readonly routerGs: number;
  readonly vectorGs: number;
}

export interface V8M8Inputs {
  readonly curve: M8Curve;
  readonly recall: M8Recall;
  /** The decisive gate: has an at-scale answer-quality eval confirmed the proxy? `false` = unresolved (the v8 case). */
  readonly answerQualityConfirmed: boolean;
}

export interface V8M8Result {
  readonly verdict: NorthStarResult['verdict'];
  readonly result: NorthStarResult;
  readonly curve: M8Curve;
  readonly recall: M8Recall;
}

/** Compute the north-star verdict from the injected M2 curve + v7-M7 recall. PURE. */
export function runV8M8(inputs: V8M8Inputs): V8M8Result {
  const advantagePositive = inputs.curve.points.every((p) => p.advantageMean > 0);
  const result = computeNorthStarVerdict({
    scaleSlope: inputs.curve.fit.slope,
    scaleAdvantagePositive: advantagePositive,
    goldRouterGs: inputs.recall.routerGs,
    goldVectorGs: inputs.recall.vectorGs,
    answerQualityConfirmed: inputs.answerQualityConfirmed,
  });
  return { verdict: result.verdict, result, curve: inputs.curve, recall: inputs.recall };
}

/** Render the dated M8 north-star audit — the verdict, the M2 proxy signal, the contradicting gold recall, the M0–M7 story. */
export function renderM8Audit(r: V8M8Result, dateLabel: string): string {
  const f = r.curve.fit;
  const sizes = r.curve.points.map((p) => p.size);
  const sizeLabel = `${Math.min(...sizes)}–${Math.max(...sizes)} docs`;
  return [
    `# ROADMAP-v8 M8 — north-star proof (global vs vector at scale) — ${dateLabel}`,
    '',
    `<!-- machine-readable: verdict=${r.verdict} proxy_slope=${f.slope} proxy_r2=${f.r2} gold_router_gs=${r.recall.routerGs} gold_vector_gs=${r.recall.vectorGs} production_changed=${r.result.productionChanged} -->`,
    '',
    `## North-star verdict: **${r.verdict}**`,
    '',
    r.result.reason,
    '',
    '## The evidence',
    '',
    `- **M2 scale-law (gold-free community-hit PROXY):** advantage = ${f.slope.toFixed(4)}·ln(size) + ${f.intercept.toFixed(4)} (r²=${f.r2.toFixed(3)}) over ${sizeLabel} — advantage POSITIVE at every tested size, growing with scale. A GO-shaped scale signal, but the proxy is COVERAGE, not answer quality (M5).`,
    `- **v7-M7 gold recall_at_k (the answer-shaped signal available):** router-global ${r.recall.routerGs} vs always-vector ${r.recall.vectorGs} — vector BEAT global. The only gold-based signal favors vector.`,
    `- **Corpus size:** ${sizeLabel} — a trend within a bounded range, NOT true scale (ADR 0006 Disconfirming #3); the fit MUST NOT be extrapolated.`,
    `- **Regression status:** production \`strategy:'global'\` default UNCHANGED (STAY); no \`src/\` default diff; \`local_fact\`/\`multi_hop\` routing unaffected.`,
    '',
    '## The v8 story (M0–M7)',
    '',
    '- **M0** corpus-scale eval harness · **M1** hypothesis test (GO-leaning, near-margin) · **M2** scale-law (advantage grows, no crossover, r²=0.83) · **M3** verdict fork → CONDITIONAL GO (ADR 0006).',
    '- **M4** corpus-scale ingest throughput + cost bound (shipped) · **M5** hierarchical community-report quality → STAY_LEVEL_0 (all-levels lossy) · **M6** posture gate → STAY (fail-closed per-collection relax gate, pending answer-quality) · **M7** live dogfood at scale + scale observability (`/v1/analytics` scale section, DOGFOOD_PASS 8/8).',
    '',
    '## What shipped (the thin-GO-path value, ADR-M8-3)',
    '',
    '- Scale ingest throughput + cost bound (M4), the fail-closed per-collection posture gate (M6, ready to relax once answer-quality confirms), and per-collection scale observability (M7). Production default is UNCHANGED (vector/opt-in).',
    '- **v9 follow-up:** a definitive answer-quality-at-scale eval (gold answers / LLM-judge at true scale) is the decisive measurement that would resolve the north-star MET vs FALSIFIED. An honest INCONCLUSIVE with three roadmaps of deferral resolved is the highest-value scientific outcome (M8 top-risk 1).',
    '',
    'Reproduce: `pnpm --filter @usetheo/rag eval:v8-m8` (reads the committed M2 scale curve; no OpenAI needed).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter @usetheo/rag eval:v8-m8`). Reads the committed M2 curve JSON; no OpenAI.
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { readFileSync, writeFileSync, mkdirSync, readdirSync } = await import('node:fs');

  const datasetsDir = fileURLToPath(new URL('./datasets/v8-scale/', import.meta.url));
  const curveFiles = readdirSync(datasetsDir)
    .filter((f) => /^v8-m2-scale-curve-.*\.json$/.test(f))
    .sort();
  const latest = curveFiles.at(-1);
  if (!latest) {
    throw new Error(
      `No v8-m2-scale-curve-*.json found under ${datasetsDir} — run \`pnpm --filter @usetheo/rag eval:v8-m2\` first (M8 consumes M2's curve).`,
    );
  }
  const curveRaw = JSON.parse(readFileSync(`${datasetsDir}${latest}`, 'utf8')) as {
    points: { size: number; advantageMean: number }[];
    fit: { slope: number; intercept: number; r2: number };
    crossoverThreshold: number | null;
  };
  const curve: M8Curve = { points: curveRaw.points, fit: curveRaw.fit, crossoverThreshold: curveRaw.crossoverThreshold };
  const recall: M8Recall = { routerGs: 0.3667, vectorGs: 0.7167 };
  const answerQualityConfirmed = process.env['V8_M8_ANSWER_QUALITY_CONFIRMED'] === 'true';

  const result = runV8M8({ curve, recall, answerQualityConfirmed });
  const date = new Date().toISOString().slice(0, 10);
  const audit = renderM8Audit(result, date);
  const auditDir = fileURLToPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m8-northstar-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');
  process.stdout.write(`${audit}\nAudit written: ${auditPath}\n(consumed M2 curve: ${latest})\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
