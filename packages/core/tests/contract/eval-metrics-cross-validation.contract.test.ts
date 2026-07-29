/**
 * M11 — cross-validation das nossas métricas contra a implementação de referência.
 *
 * ── A pergunta que este arquivo responde ────────────────────────────────────────────
 * O M10 fez o harness medir. Este responde a única coisa que ele não respondeu: **os
 * nossos números estão certos?** Um harness pode medir de forma consistente e
 * consistentemente errada, e nenhum teste nosso pegaria — porque todos comparariam a
 * nossa implementação com a nossa expectativa.
 *
 * ── Por que não precisa rodar Python ────────────────────────────────────────────────
 * O `test_metrics.py` do llama-index é uma tabela `@pytest.mark.parametrize` com os
 * **valores esperados literais** que a referência usa para validar as próprias métricas.
 * Esses literais são a verdade-base DELES. Rodar as nossas funções sobre as mesmas
 * entradas e exigir os mesmos números é a cross-validação inteira — determinística, sem
 * chave, sem service container, sem discrepância de pipeline TS-vs-Python poluindo o
 * resultado.
 *
 * Se um número divergir aqui, o defeito é **inequivocamente nosso**: a entrada é idêntica
 * e o esperado veio de fora.
 *
 * ── Convenções declaradas ANTES de comparar ─────────────────────────────────────────
 * Divergência pode vir de convenção e não de defeito, e por isso as duas ficam escritas:
 *
 *  1. **`k`** — as funções deles não recebem `k`; operam sobre a lista inteira de
 *     recuperados. As nossas recebem. Para equivaler, passamos `k = retrieved.length`.
 *  2. **Granularidade** — `HitRate` e `MRR` deles têm um modo `use_granular`. O nosso
 *     `hitRateAtK` é binário e o `mrr` é do primeiro acerto, que equivalem ao modo
 *     `use_granular=False`. Os casos granulares estão marcados e **excluídos com razão**,
 *     não silenciosamente omitidos.
 *
 * Fonte: `.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py`
 */
import { describe, expect, it } from 'vitest';

import { hitRateAtK, mrr, precisionAtK, recallAtK } from '../../src/domain/eval/metrics.js';

/** Tolerância de ponto flutuante. Declarada, não implícita. */
const TOL = 1e-9;

/** `k = retrieved.length` reproduz "sem corte", que é como a referência opera. */
const K = (retrieved: readonly string[]): number => retrieved.length;

describe('cross-validation: hitRate vs llama-index HitRate (test_metrics.py:15-24)', () => {
  // Só os casos `use_granular=False` — o nosso `hitRateAtK` é binário por contrato.
  const CASOS: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 1.0],
    [['id1', 'id2'], ['id3', 'id4'], 0.0],
  ];

  for (const [gold, retrieved, esperado] of CASOS) {
    it(`test_hit_rate_bate_com_a_referencia: gold=${gold.length} ret=${retrieved.length}`, () => {
      expect(hitRateAtK(retrieved, gold, K(retrieved))).toBeCloseTo(esperado, 9);
    });
  }
});

describe('cross-validation: mrr vs llama-index MRR (test_metrics.py:32-54)', () => {
  const CASOS: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 1 / 1],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 2],
    [['id1', 'id2'], ['id3', 'id4'], 0.0],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 1 / 1],
  ];

  for (const [gold, retrieved, esperado] of CASOS) {
    it(`test_mrr_bate_com_a_referencia: esperado=${esperado.toFixed(4)}`, () => {
      expect(mrr(retrieved, gold)).toBeCloseTo(esperado, 9);
    });
  }
});

describe('cross-validation: precision vs llama-index Precision (test_metrics.py:61-81)', () => {
  const CASOS: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 3 / 4],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 2],
    [['id1', 'id2'], ['id3', 'id4'], 0 / 2],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 2 / 3],
    [['id1', 'id2'], ['id1', 'id7', 'id15', 'id2'], 2 / 4],
  ];

  for (const [gold, retrieved, esperado] of CASOS) {
    it(`test_precision_bate_com_a_referencia: esperado=${esperado.toFixed(4)}`, () => {
      expect(precisionAtK(retrieved, gold, K(retrieved))).toBeCloseTo(esperado, 9);
    });
  }
});

describe('cross-validation: recall vs llama-index Recall (test_metrics.py:87-107)', () => {
  const CASOS: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 3 / 3],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 4],
    [['id1', 'id2'], ['id3', 'id4'], 0 / 2],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 2 / 2],
    [['id1', 'id2'], ['id1', 'id7', 'id15', 'id2'], 2 / 2],
  ];

  for (const [gold, retrieved, esperado] of CASOS) {
    it(`test_recall_bate_com_a_referencia: esperado=${esperado.toFixed(4)}`, () => {
      expect(recallAtK(retrieved, gold, K(retrieved))).toBeCloseTo(esperado, 9);
    });
  }
});

describe('cross-validation — limites declarados', () => {
  it('test_tolerancia_declarada_e_nao_implicita', () => {
    // A tolerância existe porque comparação exata de float entre duas implementações
    // independentes é ruído garantido. Declará-la é o que separa "concordam" de
    // "concordam dentro de 1e-9" — e só a segunda é uma afirmação verificável.
    expect(TOL).toBeLessThan(1e-6);
  });

  it('test_modo_granular_da_referencia_esta_fora_de_escopo_por_contrato', () => {
    // `use_granular=True` do llama-index mede fração de golds acertados, não acerto
    // binário. O nosso `hitRateAtK` é binário POR CONTRATO — e o equivalente granular
    // do nosso lado é o `recallAtK`, já coberto acima. Excluir sem dizer por quê seria
    // esconder uma divergência atrás de uma omissão.
    const gold = ['id1', 'id2', 'id3', 'id4'];
    const retrieved = ['id1', 'id5', 'id2'];

    // O granular deles daria 2/4 = 0.5. O nosso binário dá 1 — e isso está CERTO nos
    // dois casos, porque medem coisas diferentes. Quem corresponde ao 2/4 é o recall.
    expect(hitRateAtK(retrieved, gold, K(retrieved))).toBe(1);
    expect(recallAtK(retrieved, gold, K(retrieved))).toBeCloseTo(2 / 4, 9);
  });
});
