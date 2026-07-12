/**
 * ROADMAP-v5.md M2 (plan T3.1, ADR D6) — the pure GO/NO-GO verdict logic for the global-sensemaking
 * gate. Given a multi-config `EvalReport` (global / hybrid_rerank / graph_bounded), decide whether
 * `strategy:'global'` earns a GO: it must strictly beat the best comparison on the
 * `global_sensemaking` stratum recall AND not regress `local_fact` below the comparisons. Pure — no
 * I/O — so the verdict computation is unit-testable without a DB or an LLM.
 */
import type { EvalReport } from './types.js';

export const GLOBAL_CONFIG = 'global';
export const HYBRID_RERANK_CONFIG = 'hybrid_rerank';
export const GRAPH_BOUNDED_CONFIG = 'graph_bounded';

export interface GateVerdict {
  readonly verdict: 'GO' | 'NO-GO';
  readonly globalStratumRecall: number;
  readonly bestComparisonRecall: number;
  readonly localFactOk: boolean;
  readonly multiHopOk: boolean;
  readonly report: string;
}

type StratumMap = Readonly<Record<string, { recall_at_k: number } | undefined>>;

function stratRecall(bs: StratumMap, s: string): number {
  return bs[s]?.recall_at_k ?? 0;
}

/**
 * Compute the GO/NO-GO verdict + a human-readable audit body. GO iff `global`'s
 * `global_sensemaking` recall strictly exceeds the best of {hybrid_rerank, graph_bounded} AND
 * `global` does not regress `local_fact` below the best comparison.
 */
export function computeGateVerdict(report: EvalReport, dateLabel: string): GateVerdict {
  const g = report.configs[GLOBAL_CONFIG]?.by_stratum;
  const hr = report.configs[HYBRID_RERANK_CONFIG]?.by_stratum;
  const gb = report.configs[GRAPH_BOUNDED_CONFIG]?.by_stratum;
  if (g === undefined || hr === undefined || gb === undefined) {
    throw new Error('gate report missing one of the three configs (global / hybrid_rerank / graph_bounded)');
  }

  const globalGS = stratRecall(g, 'global_sensemaking');
  const bestGS = Math.max(stratRecall(hr, 'global_sensemaking'), stratRecall(gb, 'global_sensemaking'));
  const localFactOk =
    stratRecall(g, 'local_fact') >= Math.max(stratRecall(hr, 'local_fact'), stratRecall(gb, 'local_fact')) - 1e-9;
  const multiHopOk =
    stratRecall(g, 'multi_hop') >= Math.min(stratRecall(hr, 'multi_hop'), stratRecall(gb, 'multi_hop')) - 1e-9;

  // Verdict = the global-stratum win (primary) AND the plan's conservative no-regression
  // criteria on both other strata. NOTE: local_fact/multi_hop no-regression is CONSERVATIVE
  // for an OPT-IN strategy (global is selected only for global queries and structurally returns
  // no local/multi-hop chunks), so these can never help a GO — they only guard against a global
  // config that would ALSO be reasonable as a default. Kept per the plan DoD for a future GO.
  const verdict: 'GO' | 'NO-GO' = globalGS > bestGS && localFactOk && multiHopOk ? 'GO' : 'NO-GO';

  const report_ = [
    `# GraphRAG v5 M2 gate (strategy:'global') — ${dateLabel}`,
    '',
    'Structural gate: global-sensemaking retrieval vs the best of {hybrid+rerank, graph-bounded}.',
    'Semantic quality (real summaries × real embeddings) is validated by a separate live run.',
    '',
    `global_sensemaking recall: global ${globalGS.toFixed(2)} vs best-comparison ${bestGS.toFixed(2)}`,
    `local_fact no-regression: ${localFactOk ? 'ok' : 'REGRESSED'}`,
    `multi_hop check: ${multiHopOk ? 'ok' : 'below-both'}`,
    '',
    `VERDICT: ${verdict}`,
    '',
  ].join('\n');

  return { verdict, globalStratumRecall: globalGS, bestComparisonRecall: bestGS, localFactOk, multiHopOk, report: report_ };
}
