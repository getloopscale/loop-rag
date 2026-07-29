/**
 * #195 — cross-validation do nDCG graduado contra a definição oficial.
 *
 * ── Por que a verdade-base é aritmética, e não a nossa implementação ────────────────
 * Um teste que compare `ndcgAtK` com um valor que eu calculei rodando `ndcgAtK` não prova
 * nada — é a nossa expectativa validando a nossa implementação, o círculo que a
 * cross-validação existe para quebrar.
 *
 * Aqui os esperados são **derivados da fórmula**, escritos como expressão aritmética
 * literal no próprio teste. Quem lê confere a conta sem rodar código:
 *
 *     DCG@k  = Σ (2^rel_i − 1) / log2(i + 2)     para i = 0..k−1, na ordem RECUPERADA
 *     IDCG@k = mesma soma, na ordem IDEAL (graus decrescentes)
 *     nDCG@k = DCG / IDCG
 *
 * Esta é a definição que o `pytrec_eval` implementa — a biblioteca que o BEIR usa para
 * publicar seus números — e é o padrão de Järvelin & Kekäläinen com ganho exponencial.
 *
 * ── Por que não rodar o pytrec_eval de verdade ──────────────────────────────────────
 * Traria um sidecar Python para dentro de uma verificação que é aritmética pura, e a
 * variância de ambiente entraria junto. A fórmula tem quatro termos; escrevê-la é mais
 * verificável que instalar um pacote para calculá-la.
 *
 * ── O que este arquivo NÃO cobre, dito antes que alguém suponha ─────────────────────
 * Ele valida a FÓRMULA. Não valida que o nosso `k`, o nosso corte e a nossa deduplicação
 * coincidam com os do `pytrec_eval` em todos os casos de borda (empates de score, por
 * exemplo). Para uma afirmação de comparabilidade total, seria preciso rodar as duas
 * implementações sobre o mesmo `run` file.
 */
import { describe, expect, it } from 'vitest';

import { ndcgAtK } from '../../src/domain/eval/metrics.js';

/** Ganho exponencial da definição oficial. */
const g = (rel: number): number => 2 ** rel - 1;
/** Desconto posicional: a posição `i` (base 0) desconta por `log2(i+2)`. */
const d = (i: number): number => Math.log2(i + 2);

describe('cross-validation do nDCG graduado contra a definição oficial (#195)', () => {
  it('test_ranking_ideal_da_exatamente_1', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    // DCG = 3/log2(2) + 1/log2(3);  IDCG idêntico  ⇒  1
    expect(ndcgAtK(['a', 'b'], gold, 2)).toBeCloseTo(1, 12);
  });

  it('test_ordem_invertida_bate_com_a_conta_manual', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    const dcg = g(1) / d(0) + g(2) / d(1); // recuperado: b, a
    const idcg = g(2) / d(0) + g(1) / d(1); // ideal: a, b
    expect(ndcgAtK(['b', 'a'], gold, 2)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_corte_em_k_limita_o_idcg_tambem', () => {
    // Erro clássico: cortar o DCG em k e deixar o IDCG somar todos os relevantes. Isso
    // deprime o nDCG artificialmente e é uma divergência silenciosa com a definição.
    const gold = new Map([
      ['a', 2],
      ['b', 2],
      ['c', 1],
    ]);

    const dcg = g(2) / d(0); // só 'a' cabe em k=1
    const idcg = g(2) / d(0); // ideal em k=1 é UM documento de grau 2
    expect(ndcgAtK(['a'], gold, 1)).toBeCloseTo(dcg / idcg, 12);
    expect(ndcgAtK(['a'], gold, 1)).toBeCloseTo(1, 12);
  });

  it('test_tres_graus_distintos_em_ordem_arbitraria', () => {
    const gold = new Map([
      ['x', 3],
      ['y', 2],
      ['z', 1],
    ]);

    const dcg = g(1) / d(0) + g(3) / d(1) + g(2) / d(2); // recuperado: z, x, y
    const idcg = g(3) / d(0) + g(2) / d(1) + g(1) / d(2); // ideal: x, y, z
    expect(ndcgAtK(['z', 'x', 'y'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_nao_relevante_entre_relevantes_empurra_o_desconto', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    // 'ruido' não está no gold: não soma ganho, mas ocupa a posição 1 e empurra 'b' para 2.
    const dcg = g(2) / d(0) + g(1) / d(2);
    const idcg = g(2) / d(0) + g(1) / d(1);
    expect(ndcgAtK(['a', 'ruido', 'b'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_binario_e_o_caso_particular_com_todos_os_graus_1', () => {
    // Com rel=1 o ganho é 2^1−1 = 1, e a fórmula graduada vira a binária. Esta
    // equivalência é o que permite uma só implementação servir aos dois usos.
    const gold = new Map([
      ['a', 1],
      ['b', 1],
    ]);

    const dcg = 1 / d(0) + 1 / d(2);
    const idcg = 1 / d(0) + 1 / d(1);
    expect(ndcgAtK(['a', 'ruido', 'b'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
    expect(ndcgAtK(['a', 'ruido', 'b'], ['a', 'b'], 3)).toBeCloseTo(dcg / idcg, 12);
  });
});
