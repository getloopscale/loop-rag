/**
 * M10 T3.2 — testes da comparação por-caso.
 *
 * Funções puras sobre objetos em memória: sem mock, sem I/O. O caso que mais importa aqui
 * é `test_caso_removido_do_golden_set_nao_conta_como_regressao` — sem ele, melhorar o
 * dataset apareceria como piora de qualidade, e o gate viraria ruído.
 */
import { describe, expect, it } from 'vitest';

import {
  comparePerCase,
  formatRegressions,
  type PerCaseReport,
} from './per-case-baseline.js';

const m = (recall: number, mrr = 1, hit = 1) => ({
  recall_at_k: recall,
  mrr,
  hit_rate_at_k: hit,
});

describe('comparação por-caso do baseline (M10 T3.2)', () => {
  it('test_compare_aponta_qual_caso_regrediu', () => {
    const baseline: PerCaseReport = { 'q-1': m(1), 'q-2': m(1) };
    const current: PerCaseReport = { 'q-1': m(1), 'q-2': m(0) };

    const r = comparePerCase(current, baseline);

    // O ponto do módulo: não é "regrediu", é "q-2 regrediu".
    expect(r.regressions.map((x) => x.caseId)).toContain('q-2');
    expect(r.regressions.every((x) => x.caseId !== 'q-1')).toBe(true);
  });

  it('test_caso_removido_do_golden_set_nao_conta_como_regressao', () => {
    // Apagar uma pergunta ruim é melhoria do dataset. Contá-la como queda ensinaria o
    // time que o gate acusa quando a gente melhora — o caminho mais curto para desligá-lo.
    const baseline: PerCaseReport = { 'q-1': m(1), 'q-obsoleta': m(1) };
    const current: PerCaseReport = { 'q-1': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.regressions).toHaveLength(0);
    expect(r.removed).toEqual(['q-obsoleta']);
  });

  it('test_caso_novo_nao_conta_como_melhoria', () => {
    // Simétrico: não havia com o que comparar.
    const baseline: PerCaseReport = { 'q-1': m(1) };
    const current: PerCaseReport = { 'q-1': m(1), 'q-nova': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.improvements).toHaveLength(0);
    expect(r.added).toEqual(['q-nova']);
  });

  it('test_melhoria_e_reportada_separadamente_da_regressao', () => {
    const baseline: PerCaseReport = { 'q-1': m(0) };
    const current: PerCaseReport = { 'q-1': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.regressions).toHaveLength(0);
    expect(r.improvements.map((x) => x.caseId)).toEqual(['q-1']);
  });

  it('test_tolerancia_absorve_ruido_de_empate_no_ranking', () => {
    const baseline: PerCaseReport = { 'q-1': m(1, 1.0) };
    const current: PerCaseReport = { 'q-1': m(1, 0.99) };

    // Sem tolerância a diferença é regressão; com ela, é ruído absorvido.
    expect(comparePerCase(current, baseline).regressions).toHaveLength(1);
    expect(comparePerCase(current, baseline, 0.05).regressions).toHaveLength(0);
  });

  it('test_relatorio_nomeia_o_caso_antes_da_magnitude', () => {
    const baseline: PerCaseReport = { 'q-7': m(1) };
    const current: PerCaseReport = { 'q-7': m(0.5) };

    const linhas = formatRegressions(comparePerCase(current, baseline));

    // Quem lê um relatório de regressão quer saber ONDE olhar primeiro.
    expect(linhas[0]).toMatch(/^q-7: recall_at_k/u);
  });

  it('test_sem_diferenca_nao_reporta_nada', () => {
    const same: PerCaseReport = { 'q-1': m(1), 'q-2': m(0.5) };

    const r = comparePerCase(same, same);

    expect(r.regressions).toHaveLength(0);
    expect(r.improvements).toHaveLength(0);
    expect(r.removed).toHaveLength(0);
    expect(r.added).toHaveLength(0);
  });
});
