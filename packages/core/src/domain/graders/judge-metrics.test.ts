/**
 * M10 T2.1 — testes dos dois juízes novos.
 *
 * Rodam **sem chave**: o `LlmProvider` é um duplo local que devolve texto canned, que é a
 * mesma técnica do `patch_llm_predictor` do llama-index (o blueprint Q1 mediu que eles
 * mockam o LLM e NÃO mockam as métricas puras).
 *
 * O foco é o **parsing**, porque é ali que mora o defeito caro: uma resposta não-parseável
 * que virasse `0` ou `NaN` entraria silenciosamente na média e corromperia o agregado sem
 * deixar rastro.
 */
import { describe, expect, it } from 'vitest';

import { createLlmGrader } from './llm-grader.js';
import { createStubGrader } from './stub-grader.js';
import { GraderError } from './types.js';

/** `LlmProvider` mínimo que devolve sempre o mesmo texto. */
function llmReturning(text: string): Parameters<typeof createLlmGrader>[0] {
  return {
    generate: () => Promise.resolve({ text }),
  } as unknown as Parameters<typeof createLlmGrader>[0];
}

describe('gradeAnswerRelevance (M10 T2.1)', () => {
  it('test_answer_relevance_le_yes_como_verdadeiro', async () => {
    const g = createLlmGrader(llmReturning('yes'));

    await expect(g.gradeAnswerRelevance!('Q?', 'uma resposta')).resolves.toBe(true);
  });

  it('test_answer_relevance_le_no_como_falso', async () => {
    const g = createLlmGrader(llmReturning('No, it does not address the question.'));

    await expect(g.gradeAnswerRelevance!('Q?', 'uma resposta')).resolves.toBe(false);
  });

  it('test_answer_relevance_resposta_vazia_e_falso_sem_chamar_o_llm', async () => {
    let chamou = false;
    const g = createLlmGrader({
      generate: () => {
        chamou = true;
        return Promise.resolve({ text: 'yes' });
      },
    } as unknown as Parameters<typeof createLlmGrader>[0]);

    await expect(g.gradeAnswerRelevance!('Q?', '   ')).resolves.toBe(false);
    // Economia deliberada: resposta vazia não pode ser relevante, e uma chamada de LLM
    // para descobrir isso é dinheiro gasto para confirmar o óbvio.
    expect(chamou).toBe(false);
  });

  it('test_answer_relevance_resposta_nao_parseavel_lanca_erro_tipado', async () => {
    const g = createLlmGrader(llmReturning('Bem, depende do ponto de vista.'));

    // Caso negativo (`rules/testing.md § 4.1`): asserta o erro ESPECÍFICO, não "lança algo".
    await expect(g.gradeAnswerRelevance!('Q?', 'r')).rejects.toThrow(GraderError);
    await expect(g.gradeAnswerRelevance!('Q?', 'r')).rejects.toThrow(/answer-relevance/u);
  });
});

describe('gradeCorrectness (M10 T2.1)', () => {
  it('test_correctness_extrai_a_nota_da_faixa_1_a_5', async () => {
    for (const nota of ['1', '2', '3', '4', '5']) {
      const g = createLlmGrader(llmReturning(nota));

      await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).resolves.toBe(Number(nota));
    }
  });

  it('test_correctness_devolve_numero_e_nao_booleano', async () => {
    // O contrato é numérico de propósito: a métrica agregada precisa da MÉDIA das notas.
    // Com booleano, "3" e "1" viram ambos `false` e a diferença some na origem.
    const g = createLlmGrader(llmReturning('3'));

    const nota = await g.gradeCorrectness!('Q?', 'a', 'ref');

    expect(typeof nota).toBe('number');
    expect(nota).toBe(3);
  });

  it('test_correctness_resposta_sem_nota_lanca_erro_em_vez_de_devolver_zero', async () => {
    const g = createLlmGrader(llmReturning('não consigo avaliar'));

    // O ponto do teste: NÃO devolver 0. Um zero inventado entra na média e corrompe o
    // agregado sem deixar rastro — é pior que uma falha ruidosa.
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(GraderError);
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(/correctness/u);
  });

  it('test_correctness_ignora_numero_fora_da_faixa', async () => {
    const g = createLlmGrader(llmReturning('9'));

    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(GraderError);
  });
});

describe('stub grader honra os dois juízes novos (M10 T2.1)', () => {
  it('test_stub_devolve_os_valores_configurados', async () => {
    const g = createStubGrader({ answerRelevant: false, correctness: 2 });

    await expect(g.gradeAnswerRelevance!('Q?', 'r')).resolves.toBe(false);
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).resolves.toBe(2);
  });

  it('test_stub_espelha_a_economia_de_resposta_vazia_do_grader_real', async () => {
    // Um stub que divergisse do real aqui esconderia o comportamento que o teste de
    // integração depende — e a divergência só apareceria em produção.
    const g = createStubGrader({ answerRelevant: true });

    await expect(g.gradeAnswerRelevance!('Q?', '  ')).resolves.toBe(false);
  });
});
