import type { ScoredChunk } from 'looprag-contract/chunk';
import { describe, expect, it } from 'vitest';

import {
  claimsOf,
  compareWithReader,
  findRegressions,
  isRefusal,
  scoreAnswers,
  type AnswerCase,
  type AnswerReport,
} from '../../../eval/answer-scores.js';

const chunk = (marker: string, text: string): ScoredChunk =>
  ({ id: `chk_00000000000000000${marker}`, document_id: `doc_${marker}`, text }) as ScoredChunk;

const LEAVE = chunk('aaaaaa1', 'Up to 5 unused days move to the next year.');
const SICK = chunk('bbbbbb2', 'A certificate is needed from the third day on.');

const read = (answer: string, language = 'en') =>
  claimsOf(answer, [LEAVE, SICK], language).map((c) => [c.text, c.passages.map((p) => p.id.slice(-7))]);

describe('claimsOf', () => {
  it('gives each sentence the passages it cites', () => {
    expect(read('Up to 5 days move [aaaaaa1]. A note is needed from day 3 [bbbbbb2].')).toEqual([
      ['Up to 5 days move.', ['aaaaaa1']],
      ['A note is needed from day 3.', ['bbbbbb2']],
    ]);
  });

  it('keeps a marker written after the full stop with the sentence before it', () => {
    expect(read('Up to 5 days move. [aaaaaa1] A note is needed. [bbbbbb2]')).toEqual([
      ['Up to 5 days move.', ['aaaaaa1']],
      ['A note is needed.', ['bbbbbb2']],
    ]);
  });

  it('gives markers alone on the last line to the text before them', () => {
    expect(read('Five days move and a note is needed.\n\n[aaaaaa1] [bbbbbb2]')).toEqual([
      ['Five days move and a note is needed.', ['aaaaaa1', 'bbbbbb2']],
    ]);
  });

  it('joins a sentence without a citation to the next one that has it', () => {
    expect(read('Sim. Até 5 dias passam para o outro ano [aaaaaa1].', 'pt')).toEqual([
      ['Sim. Até 5 dias passam para o outro ano.', ['aaaaaa1']],
    ]);
  });

  it('returns a claim that cites nothing, or cites a passage nobody retrieved, with no passage', () => {
    expect(read('Up to 5 days move [aaaaaa1]. The rest is paid in cash.')).toEqual([
      ['Up to 5 days move.', ['aaaaaa1']],
      ['The rest is paid in cash.', []],
    ]);
    expect(read('Up to 5 days move [zzzzzz9].')).toEqual([['Up to 5 days move.', []]]);
  });

  it('reads each item of a list and skips the line that introduces it', () => {
    expect(read('The rules are:\n\n- 5 days move [aaaaaa1]\n- note from day 3 [bbbbbb2]')).toEqual([
      ['- 5 days move', ['aaaaaa1']],
      ['- note from day 3', ['bbbbbb2']],
    ]);
  });
});

describe('isRefusal', () => {
  it('accepts the sentence of the prompt whatever its quotes and spaces', () => {
    expect(isRefusal('I cannot answer based on the provided context.')).toBe(true);
    expect(isRefusal('"I cannot answer based on the provided context."\n')).toBe(true);
  });

  it('does not accept a refusal in other words, nor an answer that starts as one', () => {
    expect(isRefusal('Não há informação sobre isso.')).toBe(false);
    expect(isRefusal('I cannot answer based on the provided context. But it is usually 5 days.')).toBe(false);
  });
});

const answered = (over: Partial<AnswerCase>): AnswerCase => ({
  id: 'q',
  question: 'q?',
  documents: ['leave'],
  retrieved: ['leave'],
  answer: 'a',
  refused: false,
  correct: true,
  grounded: true,
  check_ms: 1,
  claims: [{ text: 'a', passages: ['p'], supported: true }],
  ...over,
});

describe('scoreAnswers', () => {
  it('counts a refusal as right only when the documents have no answer', () => {
    const scores = scoreAnswers(
      [
        answered({}),
        answered({ retrieved: ['other', 'leave'], refused: true, correct: false, grounded: null, claims: [] }),
        answered({ documents: [], refused: true, correct: null, grounded: null, claims: [] }),
        answered({ documents: [], correct: null, claims: [{ text: 'made up', passages: [], supported: false }] }),
      ],
      5,
    );

    expect(scores).toEqual({
      recall_at_k: 1,
      mrr: 0.75,
      answered_correctly: 0.5,
      claims_supported: 0.5,
      refused_without_answer: 0.5,
      counts: {
        with_answer: 2,
        correct: 1,
        wrongly_refused: 1,
        without_answer: 2,
        refused: 1,
        claims: 2,
        supported: 1,
        uncited: 1,
        answers: 2,
        answers_without_source: 1,
        correct_grounded: 1,
        wrong: 1,
        wrong_grounded: 1,
      },
    });
  });
});

describe('the check of the whole answer', () => {
  it('is right when it accepts a correct answer and rejects a wrong one', () => {
    const { counts } = scoreAnswers(
      [
        answered({ grounded: true }),
        answered({ grounded: false }),
        answered({ correct: false, grounded: false }),
        answered({ correct: false, grounded: true }),
        answered({ documents: [], correct: null, grounded: false }),
        answered({ refused: true, correct: false, grounded: null }),
      ],
      5,
    );
    expect(counts).toMatchObject({ correct: 2, correct_grounded: 1, wrong: 3, wrong_grounded: 1 });
  });
});

describe('findRegressions', () => {
  const report = (refused: number, k = 5): AnswerReport => ({
    k,
    languages: { pt: { ...scoreAnswers([answered({})], 5), refused_without_answer: refused } },
  });

  it('names the language and the score that dropped beyond its tolerance', () => {
    expect(findRegressions(report(0.6), report(0.9))).toEqual([
      { language: 'pt', metric: 'refused_without_answer', baseline: 0.9, current: 0.6 },
    ]);
  });

  it('tolerates a drop as large as the tolerance, and any gain', () => {
    expect(findRegressions(report(0.8), report(0.9))).toEqual([]);
    expect(findRegressions(report(1), report(0.1))).toEqual([]);
  });

  it('refuses to compare runs with another k or without a language', () => {
    expect(() => findRegressions(report(1, 5), report(1, 8))).toThrow(/k=8.*k=5/u);
    expect(() => findRegressions({ k: 5, languages: {} }, report(1))).toThrow(/'pt'/u);
  });
});

describe('compareWithReader', () => {
  const pairs = (judge: boolean, reader: boolean, n: number) => Array.from({ length: n }, () => ({ judge, reader }));

  it('reports the agreement beyond chance and the direction of the mistakes', () => {
    // The worked example of the kappa article in Wikipedia: 20, 5, 10 and 15 of 50 give 0.4.
    const result = compareWithReader([
      ...pairs(true, true, 20),
      ...pairs(true, false, 5),
      ...pairs(false, true, 10),
      ...pairs(false, false, 15),
    ]);

    expect(result).toMatchObject({ labelled: 50, agreed: 35, judge_too_lenient: 5, judge_too_strict: 10 });
    expect(result.kappa).toBeCloseTo(0.4, 10);
  });

  it('gives no kappa when it has no value', () => {
    expect(compareWithReader([]).kappa).toBeNull();
    expect(compareWithReader(pairs(true, true, 4)).kappa).toBeNull();
  });
});
