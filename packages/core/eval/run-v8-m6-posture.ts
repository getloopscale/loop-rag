/**
 * ROADMAP-v8 M6 T2.1 — the posture-gate verdict DRIVER.
 *
 * Consumes M2's committed scale curve (Rule 9 — do NOT re-run the expensive N/2N/4N OpenAI sweep; M2
 * IS the scale measurement, M6's dep = "M2 threshold T") + the v7-M7 gold recall constants, feeds the
 * strongest-scale point into the pure `computePostureGate` with `answerQualityConfirmed=false` (the M8
 * precondition is unmet — M8 runs AFTER M6), and renders the honest STAY verdict audit.
 *
 * DIP (mirroring the runV8M2 / runV8M5 seams): `runV8M6` takes INJECTED inputs (curve + recall +
 * confirm flag) so the verdict + audit are unit-testable with zero disk/OpenAI/Postgres. The thin
 * `main()` is the impure composition root: it reads the M2 curve JSON off disk and writes the dated audit.
 *
 * Honesty (Rule 3): the M2 community-hit proxy shows global ahead at every tested size, but the proxy
 * is COVERAGE-not-quality (M5) AND it CONTRADICTS v7-M7's gold recall_at_k (vector 0.7167 beat global
 * 0.3667). The gate is therefore fail-closed pending M8; the audit states this reconciliation plainly
 * and never emits RELAX on the proxy alone.
 */
import { fileURLToPath } from 'node:url';

import { computePostureGate } from '../src/domain/eval/index.js';
import type { PostureGateResult, PostureVerdict } from '../src/domain/eval/index.js';

/** One M2 (size, advantage) point. */
export interface M6CurvePoint {
  readonly size: number;
  readonly advantageMean: number;
  readonly advantageStd: number;
}

/** The subset of M2's committed curve the gate needs (per-size advantages + the crossover threshold). */
export interface M6Curve {
  readonly points: readonly M6CurvePoint[];
  /** The M2 crossover threshold T (docs); `null` = "global already ahead" at every tested size. */
  readonly crossoverThreshold: number | null;
  readonly note: string;
}

/** The v7-M7 gold recall_at_k on global_sensemaking — the CONTRADICTING signal (vector beat global). */
export interface M6Recall {
  readonly routerGs: number;
  readonly vectorGs: number;
}

/** Injected inputs (DIP). `collectionSize` defaults to the largest tested size (strongest scale signal). */
export interface V8M6Inputs {
  readonly curve: M6Curve;
  readonly recall: M6Recall;
  /** The M8 precondition: at-scale answer-quality does NOT contradict the proxy. `false` until M8 runs. */
  readonly answerQualityConfirmed: boolean;
  /** Which collection size to gate on (default: the largest tested size). */
  readonly collectionSize?: number;
}

export interface V8M6Result {
  readonly gate: PostureGateResult;
  readonly verdict: PostureVerdict;
  /** The per-size advantage table (Markdown). */
  readonly table: string;
  /** The v7-M7 gold recall carried through so the audit renders the contradicting signal. */
  readonly recall: M6Recall;
}

/** The largest tested size and its advantage — the strongest scale signal available. */
function strongestPoint(curve: M6Curve): M6CurvePoint {
  // Non-empty by contract (M2 always emits ≥2 points); reduce picks the max-size point.
  return curve.points.reduce((best, p) => (p.size > best.size ? p : best), curve.points[0] as M6CurvePoint);
}

/** Render the per-size advantage table (Markdown). */
function renderTable(points: readonly M6CurvePoint[]): string {
  const rows = points.map((p) => `| ${p.size} | ${p.advantageMean.toFixed(3)}±${p.advantageStd.toFixed(3)} |`);
  return ['| corpus size | community-hit advantage (router − vector, mean±std) |', '|---|---|', ...rows].join('\n');
}

/**
 * Compute the M6 posture verdict from the injected M2 curve + v7-M7 recall + M8 confirm flag.
 * PURE — a deterministic function of the inputs.
 */
export function runV8M6(inputs: V8M6Inputs): V8M6Result {
  const point = strongestPoint(inputs.curve);
  const collectionSize = inputs.collectionSize ?? point.size;
  const gate = computePostureGate({
    collectionSize,
    globalAdvantage: point.advantageMean,
    threshold: inputs.curve.crossoverThreshold,
    answerQualityConfirmed: inputs.answerQualityConfirmed,
  });
  return { gate, verdict: gate.verdict, table: renderTable(inputs.curve.points), recall: inputs.recall };
}

/** Render the dated M6 verdict audit — the per-size table, the contradicting gold recall, the verdict, the honest caveat, the reopen trigger. */
export function renderM6Audit(result: V8M6Result, dateLabel: string): string {
  const r = result.recall;
  // The gate.reason already opens with the verdict token ("STAY — …"); strip it so the audit's bold
  // verdict is not double-printed (review F: "STAY — STAY —"). Non-verdict reasons pass through.
  const reasonClause = result.gate.reason.replace(/^(STAY|RELAX)\s+—\s+/u, '');
  return [
    `# ROADMAP-v8 M6 posture gate — RELAX-at-scale (per-collection / size-gated) — ${dateLabel}`,
    '',
    `Posture verdict: **${result.verdict}** — ${reasonClause}`,
    '',
    '## Community-hit advantage across the tested 4–16-doc range (M2 — the gold-free proxy)',
    result.table,
    '',
    '> Caveat (Rule 3 + ADR 0006 Disconfirming #3): sizes are 4/8/16 docs — a *trend within a bounded',
    '> range*, NOT true scale. The fit MUST NOT be extrapolated to a production corpus; this is one small',
    '> corpus, so the gate stays fail-closed + per-collection rather than a blanket size rule.',
    '',
    '## The contradicting gold signal (v7-M7 recall_at_k on global_sensemaking)',
    `router-global ${r.routerGs} vs always-vector ${r.vectorGs} — on gold recall, **vector beat global** (the v7-M7 STAY).`,
    '',
    '## Reconciliation (Rule 3 — two metrics disagree)',
    '> The M2 community-hit advantage is a COVERAGE proxy, NOT answer quality (M5 proved all-levels is a',
    '> lossy retrieval artifact on this same metric). It shows global ahead at every tested size, but',
    '> v7-M7\'s gold recall_at_k CONTRADICTS it (vector out-recalled router-global). Per ADR 0006 the',
    '> relax is therefore additionally gated on M8\'s answer-quality validation at scale not contradicting',
    '> the proxy. That gate (`answerQualityConfirmed`) is UNMET today (M8 runs after M6) → the gate',
    '> fail-closes and the verdict is STAY: production `strategy:\'global\'` default is UNCHANGED, never a',
    '> blanket flip (Rule 4). The gate is per-collection + size + advantage gated and ready to RELAX',
    '> per-collection once confirmed.',
    '',
    '## Reopen trigger',
    'M8 answer-quality validation at scale confirming (not contradicting) the community-hit proxy. Until',
    'then the router stays OPT-IN (fail-closing to vector) for global_sensemaking; no production default change.',
    '',
    'Reproduce: `pnpm --filter @usetheo/rag eval:v8-m6` (reads the committed M2 scale curve; no OpenAI needed).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter @usetheo/rag eval:v8-m6`).
// Impure composition root — reads the committed M2 curve JSON off disk, writes the dated audit. No OpenAI.
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { readFileSync, writeFileSync, mkdirSync, readdirSync } = await import('node:fs');

  // Find the latest committed M2 scale-curve artifact (fail-fast if absent — never fabricate a curve).
  const datasetsDir = fileURLToPath(new URL('./datasets/v8-scale/', import.meta.url));
  const curveFiles = readdirSync(datasetsDir)
    .filter((f) => /^v8-m2-scale-curve-.*\.json$/.test(f))
    .sort();
  const latest = curveFiles.at(-1);
  if (!latest) {
    throw new Error(
      `No v8-m2-scale-curve-*.json found under ${datasetsDir} — run \`pnpm --filter @usetheo/rag eval:v8-m2\` first (M6 consumes M2's curve).`,
    );
  }
  const curveRaw = JSON.parse(readFileSync(`${datasetsDir}${latest}`, 'utf8')) as {
    points: M6CurvePoint[];
    crossoverThreshold: number | null;
    note: string;
  };
  const curve: M6Curve = { points: curveRaw.points, crossoverThreshold: curveRaw.crossoverThreshold, note: curveRaw.note };

  // v7-M7 gold recall constants (the contradicting signal — from the v7-M7 posture audit machine-readable line).
  const recall: M6Recall = { routerGs: 0.3667, vectorGs: 0.7167 };

  // The M8 answer-quality gate is UNMET (M8 runs after M6) → fail-closed → STAY.
  const answerQualityConfirmed = process.env['V8_M6_ANSWER_QUALITY_CONFIRMED'] === 'true';

  const result = runV8M6({ curve, recall, answerQualityConfirmed });
  const date = new Date().toISOString().slice(0, 10);
  const audit = renderM6Audit(result, date);

  const auditDir = fileURLToPath(new URL('../../../.claude/knowledge-base/audits/', import.meta.url));
  mkdirSync(auditDir, { recursive: true });
  const auditPath = `${auditDir}v8-m6-posture-${date}.md`;
  writeFileSync(auditPath, audit, 'utf8');
  process.stdout.write(`${audit}\nAudit written: ${auditPath}\n(consumed M2 curve: ${latest})\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
