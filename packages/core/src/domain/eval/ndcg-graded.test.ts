/**
 * #195 — nDCG com relevância GRADUADA.
 *
 * ── O defeito ────────────────────────────────────────────────────────────────────────
 * `ndcgAtK` usava ganho binário: `dcg += 1 / log2(i+2)`, sempre 1, independente do grau.
 * O nfcorpus (BEIR) é graduado — 11.758 julgamentos de grau 1 e 576 de grau 2 — e o nDCG
 * oficial usa ganho `2^rel − 1` com IDCG ordenado por grau decrescente.
 *
 * Não era diferença de calibração: eram **definições diferentes**. O número que saía não
 * era comparável com a literatura, e o `nDCG@5 = 0,4143` reportado para o nfcorpus foi
 * citado como se fosse.
 *
 * ── A propriedade que a correção NÃO pode quebrar ────────────────────────────────────
 * Com todos os graus iguais a 1, `2^1 − 1 = 1` — o ganho graduado **degenera exatamente**
 * no binário. Isso não é coincidência conveniente: é o que permite a mesma função servir
 * aos dois casos sem um segundo caminho de código, e é por isso que o chamador de produção
 * existente (`evaluator.ts:94`) não muda de comportamento. O primeiro teste abaixo trava
 * essa equivalência.
 */
import { describe, expect, it } from 'vitest';

import { ndcgAtK } from './metrics.js';

describe('nDCG graduado (#195)', () => {
  it('test_graus_todos_1_degenera_no_binario', () => {
    // A garantia de retro-compatibilidade, afirmada como teste e não como comentário.
    const retrieved = ['a', 'b', 'c'];
    const goldArray = ['a', 'c'];
    const goldMap = new Map([
      ['a', 1],
      ['c', 1],
    ]);

    expect(ndcgAtK(retrieved, goldMap, 3)).toBeCloseTo(ndcgAtK(retrieved, goldArray, 3), 12);
  });

  it('test_documento_de_grau_maior_vale_mais_no_topo', () => {
    // O ponto inteiro da relevância graduada: colocar o MAIS relevante primeiro deve
    // pontuar mais que colocar o menos relevante primeiro. Com ganho binário os dois
    // dariam o mesmo número — que é o defeito.
    const gold = new Map([
      ['forte', 2],
      ['fraco', 1],
    ]);

    const melhor = ndcgAtK(['forte', 'fraco'], gold, 2);
    const pior = ndcgAtK(['fraco', 'forte'], gold, 2);

    expect(melhor).toBeGreaterThan(pior);
    // E a ordem ideal é, por definição, 1.
    expect(melhor).toBeCloseTo(1, 12);
  });

  it('test_ganho_segue_2_elevado_a_rel_menos_1', () => {
    // Um único documento de grau 2 no topo, com k=1: DCG = (2^2−1)/log2(2) = 3.
    // IDCG idem, então nDCG = 1. O teste que importa é o próximo, que separa os ganhos.
    const gold = new Map([['x', 2]]);

    expect(ndcgAtK(['x'], gold, 1)).toBeCloseTo(1, 12);
  });

  it('test_idcg_ordena_por_grau_decrescente', () => {
    // Recuperamos só o de grau 1, em primeiro lugar. O ideal seria o de grau 2 primeiro.
    //   DCG  = (2^1−1)/log2(2) = 1
    //   IDCG = (2^2−1)/log2(2) + (2^1−1)/log2(3) = 3 + 0.6309 = 3.6309
    //   nDCG = 1 / 3.6309 = 0.2754
    // Se o IDCG NÃO ordenasse por grau, daria outro número — é essa a asserção.
    const gold = new Map([
      ['forte', 2],
      ['fraco', 1],
    ]);

    const esperado = 1 / (3 + 1 / Math.log2(3));

    expect(ndcgAtK(['fraco'], gold, 2)).toBeCloseTo(esperado, 12);
  });

  it('test_grau_zero_nao_conta_como_relevante', () => {
    // Caso negativo: grau 0 é o jeito canônico de dizer "julgado e NÃO relevante" nos
    // datasets de IR. Tratá-lo como relevante inflaria toda métrica.
    const gold = new Map([
      ['a', 0],
      ['b', 1],
    ]);

    expect(ndcgAtK(['a'], gold, 2)).toBe(0);
    expect(ndcgAtK(['b'], gold, 2)).toBeCloseTo(1, 12);
  });

  it('test_gold_vazio_devolve_zero', () => {
    expect(ndcgAtK(['a'], new Map(), 5)).toBe(0);
  });

  it('test_duplicata_recuperada_conta_uma_vez', () => {
    // Preserva a semântica de conjunto que o binário já tinha: sem isso o DCG poderia
    // ultrapassar o IDCG e o nDCG passar de 1.
    const gold = new Map([['a', 2]]);

    expect(ndcgAtK(['a', 'a', 'a'], gold, 3)).toBeLessThanOrEqual(1);
  });
});
