/**
 * M10 T3.2 — comparação de baseline **por exemplo**, não só por agregado.
 *
 * ── Por que isto existe ─────────────────────────────────────────────────────────────
 * `compareToBaseline` compara médias. Uma média responde **"regrediu?"**; ela não responde
 * **"qual pergunta regrediu?"**. Para uma guarda de regressão, essa é a diferença entre um
 * alarme e um diagnóstico — e um alarme sem diagnóstico é desligado pela primeira pessoa
 * que se irrita com ele.
 *
 * O `hipporag` devolve `(pooled_eval_results, example_eval_results)` nos dois módulos de
 * avaliação (`qa_eval.py:47`, `retrieval_eval.py:74`). É o padrão que este módulo adota.
 *
 * ── Por que um módulo novo em vez de estender `baseline.ts` ─────────────────────────
 * `compareToBaseline` tem **2 chamadores de produção**; o formato `EvalReport` que ele
 * consome é público. Acrescentar dados por-caso ali mudaria a forma de um tipo em uso.
 * Este módulo opera sobre um artefato próprio e opcional: baselines antigos continuam
 * parseando, e quem não quiser o detalhe não paga por ele.
 */

/** Métricas guardadas por caso. Deliberadamente as mesmas do agregado. */
export interface CaseMetrics {
  readonly recall_at_k: number;
  readonly mrr: number;
  readonly hit_rate_at_k: number;
}

/** O mapa `caseId → métricas` de uma execução. */
export type PerCaseReport = Readonly<Record<string, CaseMetrics>>;

/** O que mudou num caso entre a baseline e a execução atual. */
export interface CaseDelta {
  readonly caseId: string;
  readonly metric: keyof CaseMetrics;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
}

/** O resultado da comparação — regressões, melhorias e o que entrou/saiu do golden set. */
export interface PerCaseComparison {
  readonly regressions: readonly CaseDelta[];
  readonly improvements: readonly CaseDelta[];
  /** Casos que existiam na baseline e não existem mais no dataset atual. */
  readonly removed: readonly string[];
  /** Casos novos, ausentes da baseline. */
  readonly added: readonly string[];
}

const METRICS: readonly (keyof CaseMetrics)[] = ['recall_at_k', 'mrr', 'hit_rate_at_k'];

/**
 * Compara duas execuções caso a caso.
 *
 * ── A decisão que evita um falso alarme recorrente (EC-5) ───────────────────────────
 * Um caso presente na baseline e **ausente** no dataset atual não é regressão: é remoção.
 * Sem essa distinção, apagar uma pergunta ruim do golden set apareceria como queda de
 * qualidade, e o time aprenderia que "o gate acusa quando a gente melhora o dataset" — o
 * caminho mais curto para desligá-lo.
 *
 * Simetricamente, um caso novo não é melhoria: não havia com o que comparar.
 *
 * `tolerance` existe porque igualdade exata de ponto flutuante produziria ruído a cada
 * reordenação de empate no ranking; o default 0 mantém o comportamento estrito para quem
 * não quiser tolerância.
 */
export function comparePerCase(
  current: PerCaseReport,
  baseline: PerCaseReport,
  tolerance = 0,
): PerCaseComparison {
  const regressions: CaseDelta[] = [];
  const improvements: CaseDelta[] = [];

  for (const [caseId, cur] of Object.entries(current)) {
    const base = baseline[caseId];
    if (base === undefined) continue; // caso novo — tratado abaixo, nunca como melhoria
    for (const metric of METRICS) {
      const delta = cur[metric] - base[metric];
      if (delta < -tolerance) {
        regressions.push({ caseId, metric, baseline: base[metric], current: cur[metric], delta });
      } else if (delta > tolerance) {
        improvements.push({ caseId, metric, baseline: base[metric], current: cur[metric], delta });
      }
    }
  }

  return {
    regressions,
    improvements,
    removed: Object.keys(baseline).filter((id) => current[id] === undefined),
    added: Object.keys(current).filter((id) => baseline[id] === undefined),
  };
}

/**
 * Uma linha por regressão, pronta para o relatório.
 *
 * O formato nomeia o caso primeiro porque é a informação que faltava: quem lê um relatório
 * de regressão quer saber **onde olhar**, não a magnitude média.
 */
export function formatRegressions(comparison: PerCaseComparison): readonly string[] {
  return comparison.regressions.map(
    (r) =>
      `${r.caseId}: ${r.metric} ${r.baseline.toFixed(3)} → ${r.current.toFixed(3)} (${r.delta.toFixed(3)})`,
  );
}
