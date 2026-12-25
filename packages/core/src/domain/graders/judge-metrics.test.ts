/**
 * M10 T2.1: tests of the two new judges.
 *
 * They run **without a key**: the `LlmProvider` is a local double that returns canned text, which is the
 * same technique as the `patch_llm_predictor` of llama-index (the blueprint Q1 measured that they
 * mock the LLM and do NOT mock the pure metrics).
 *
 * The focus is **parsing**, because that is where the expensive defect lives: an unparseable reply
 * that became `0` or `NaN` would silently enter the mean and corrupt the aggregate without
 * leaving a trace.
 */
import { describe, expect, it } from 'vitest';

import { createLlmGrader } from './llm-grader.js';
import { createStubGrader } from './stub-grader.js';
import { GraderError } from './types.js';

/** Minimal `LlmProvider` that always returns the same text. */
function llmReturning(text: string): Parameters<typeof createLlmGrader>[0] {
  return {
    generate: () => Promise.resolve({ text }),
  } as unknown as Parameters<typeof createLlmGrader>[0];
}

describe('gradeAnswerRelevance (M10 T2.1)', () => {
  it('test_answer_relevance_reads_yes_as_true', async () => {
    const g = createLlmGrader(llmReturning('yes'));

    await expect(g.gradeAnswerRelevance!('Q?', 'uma resposta')).resolves.toBe(true);
  });

  it('test_answer_relevance_reads_no_as_false', async () => {
    const g = createLlmGrader(llmReturning('No, it does not address the question.'));

    await expect(g.gradeAnswerRelevance!('Q?', 'uma resposta')).resolves.toBe(false);
  });

  it('test_answer_relevance_empty_answer_is_false_without_calling_llm', async () => {
    let chamou = false;
    const g = createLlmGrader({
      generate: () => {
        chamou = true;
        return Promise.resolve({ text: 'yes' });
      },
    } as unknown as Parameters<typeof createLlmGrader>[0]);

    await expect(g.gradeAnswerRelevance!('Q?', '   ')).resolves.toBe(false);
    // Deliberate saving: an empty answer cannot be relevant, and an LLM call
    // to find that out is money spent to confirm the obvious.
    expect(chamou).toBe(false);
  });

  it('test_answer_relevance_unparseable_reply_throws_typed_error', async () => {
    const g = createLlmGrader(llmReturning('Bem, depende do ponto de vista.'));

    // Negative case (`rules/testing.md § 4.1`): asserts the SPECIFIC error, not "throws something".
    await expect(g.gradeAnswerRelevance!('Q?', 'r')).rejects.toThrow(GraderError);
    await expect(g.gradeAnswerRelevance!('Q?', 'r')).rejects.toThrow(/answer-relevance/u);
  });
});

describe('gradeCorrectness (M10 T2.1)', () => {
  it('test_correctness_extracts_score_in_range_1_to_5', async () => {
    for (const score of ['1', '2', '3', '4', '5']) {
      const g = createLlmGrader(llmReturning(score));

      await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).resolves.toBe(Number(score));
    }
  });

  it('test_correctness_returns_number_not_boolean', async () => {
    // The contract is numeric on purpose: the aggregate metric needs the MEAN of the scores.
    // With a boolean, "3" and "1" both become `false` and the difference vanishes at the source.
    const g = createLlmGrader(llmReturning('3'));

    const score = await g.gradeCorrectness!('Q?', 'a', 'ref');

    expect(typeof score).toBe('number');
    expect(score).toBe(3);
  });

  it('test_correctness_reply_without_score_throws_instead_of_returning_zero', async () => {
    const g = createLlmGrader(llmReturning('não consigo avaliar'));

    // The point of the test: do NOT return 0. A made-up zero enters the mean and corrupts the
    // aggregate without leaving a trace: it is worse than a noisy failure.
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(GraderError);
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(/correctness/u);
  });

  it('test_correctness_ignores_number_out_of_range', async () => {
    const g = createLlmGrader(llmReturning('9'));

    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).rejects.toThrow(GraderError);
  });
});

describe('stub grader honors the two new judges (M10 T2.1)', () => {
  it('test_stub_returns_configured_values', async () => {
    const g = createStubGrader({ answerRelevant: false, correctness: 2 });

    await expect(g.gradeAnswerRelevance!('Q?', 'r')).resolves.toBe(false);
    await expect(g.gradeCorrectness!('Q?', 'a', 'ref')).resolves.toBe(2);
  });

  it('test_stub_mirrors_empty_answer_shortcut_of_real_grader', async () => {
    // A stub that diverged from the real one here would hide the behavior the integration
    // test depends on, and the divergence would only show up in production.
    const g = createStubGrader({ answerRelevant: true });

    await expect(g.gradeAnswerRelevance!('Q?', '  ')).resolves.toBe(false);
  });
});
