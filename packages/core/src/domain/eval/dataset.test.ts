/**
 * M10 T1.1 — testes do contrato do golden set.
 *
 * O teste central aqui é `test_dataset_rejeita_gold_em_template`: ele é o **teste de
 * regressão da #183**. Sem ele, nada impede que alguém volte a commitar um golden set
 * com `<replace-with-doc-id>` e o eval volte a rodar sem medir — que é exatamente como
 * o defeito chegou até aqui, atravessando um milestone marcado `[x]`.
 *
 * Sem mock: são funções puras sobre estruturas em memória. Mesma disciplina do
 * `test_metrics.py` do llama-index, que o blueprint (Q1) confirmou ser mock-free.
 */
import { describe, expect, it } from 'vitest';

import {
  EvalDatasetError,
  countNoHitQueries,
  validateGoldenSet,
  type EvalGoldenSet,
} from './dataset.js';

/** Golden set mínimo e VÁLIDO — a base que cada teste degrada de um jeito. */
function makeSet(over: Partial<EvalGoldenSet> = {}): EvalGoldenSet {
  return {
    corpus: {
      'doc-1': { id: 'doc-1', title: 'Coleções', text: 'Uma coleção agrupa documentos.' },
      'doc-2': { id: 'doc-2', title: 'Ingestão', text: 'A ingestão divide o documento em chunks.' },
    },
    queries: [
      { id: 'q-1', question: 'O que é uma coleção?' },
      { id: 'q-2', question: 'Pergunta sem resposta no corpus' },
    ],
    qrels: {
      'q-1': { 'doc-1': 1 },
      // caso negativo declarado EXPLICITAMENTE, não por omissão
      'q-2': {},
    },
    ...over,
  };
}

describe('contrato do golden set (M10 T1.1)', () => {
  it('test_aceita_golden_set_valido', () => {
    const set = makeSet();

    expect(validateGoldenSet(set)).toBe(set);
  });

  it('test_dataset_rejeita_gold_em_template', () => {
    // Regressão da #183: exatamente a forma que existe hoje em
    // `packages/core/eval/fixtures/labeled-corpus.json` (2 de 2 gold IDs).
    const set = makeSet({ qrels: { 'q-1': { '<replace-with-doc-id>': 1 }, 'q-2': {} } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    // A mensagem precisa NOMEAR o defeito — um erro tipado com texto genérico obriga
    // quem o recebe a ir ler o código para saber o que fazer (`rules/error-handling.md § 2`).
    expect(() => validateGoldenSet(set)).toThrow(/template/u);
  });

  it('test_rejeita_qrel_apontando_doc_fora_do_corpus', () => {
    const set = makeSet({ qrels: { 'q-1': { 'doc-inexistente': 1 }, 'q-2': {} } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    expect(() => validateGoldenSet(set)).toThrow(/doc-inexistente/u);
  });

  it('test_rejeita_query_sem_entrada_em_qrels', () => {
    // Ausência da chave é ambígua entre "esqueci de rotular" e "não tem resposta".
    // O contrato exige o objeto vazio para o segundo caso.
    const set = makeSet({ qrels: { 'q-1': { 'doc-1': 1 } } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    expect(() => validateGoldenSet(set)).toThrow(/q-2/u);
  });

  it('test_caso_negativo_declarado_com_objeto_vazio_e_aceito_e_contado', () => {
    const set = makeSet();

    expect(() => validateGoldenSet(set)).not.toThrow();
    // O caso negativo é resultado ESPERADO, não falha (EC-6). Contá-lo separadamente é o
    // que permite distinguir "recuperou nada porque não há o que recuperar" de "errou".
    expect(countNoHitQueries(set)).toBe(1);
  });

  it('test_golden_set_sem_caso_negativo_conta_zero', () => {
    const set = makeSet({
      queries: [{ id: 'q-1', question: 'O que é uma coleção?' }],
      qrels: { 'q-1': { 'doc-1': 1 } },
    });

    expect(countNoHitQueries(set)).toBe(0);
  });
});
