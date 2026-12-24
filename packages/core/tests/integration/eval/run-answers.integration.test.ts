/**
 * The answer measurement against a real Postgres, with a scripted model: a question the documents
 * answer, one they do not, and a claim the cited passage does not support.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { askQuestions, checkAnswerSet, judgeLabelledClaims, renderReport, withSystemPrompt, type AnswerSet } from '../../../eval/run-answers.js';
import { scoreAnswers } from '../../../eval/answer-scores.js';
import type { LlmProvider, Message } from '../../../src/domain/llm-providers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const embedder = {
  provider: 'stub' as const,
  model: 'stub',
  embed: (text: string): Promise<number[]> => Promise.resolve(stubEmbed(text)),
  embedBatch: (texts: string[]): Promise<number[][]> => Promise.resolve(texts.map((t) => stubEmbed(t))),
};

const scripted = (reply: (system: string, user: string) => string): LlmProvider => ({
  generate: (messages: Message[]) =>
    Promise.resolve({
      text: reply(messages[0]!.content, messages[1]!.content),
      finishReason: 'stop',
      raw: null,
    }),
  generateStream: () => {
    throw new Error('the measurement does not stream');
  },
});

const set: AnswerSet = {
  language: 'pt',
  documents: [
    { id: 'leave', title: 'Férias', text: 'São 26 dias de férias por ano.' },
    { id: 'hotel', title: 'Hotel', text: 'O limite é de 140 euros por noite.' },
  ],
  questions: [
    { id: 'days', question: 'Quantos dias de férias?', documents: ['leave'], answer: '26 dias.' },
    { id: 'paris', question: 'Qual o limite em Paris?', documents: [], answer: null },
  ],
};

/** Cites the passage that has `needle`, by the marker the prompt gave it. */
const cite = (user: string, needle: string): string =>
  /\[[a-z0-9_]{7}\]/u.exec(user.split('\n').find((l) => l.includes(needle)) ?? '')?.[0] ?? '';

describeIntegration('askQuestions', () => {
  setupCleanDb({ beforeEach, afterAll });

  const model = scripted((_system, user) =>
    user.includes('Question: Quantos dias')
      ? `São 26 dias ${cite(user, '26 dias')}. Eles são pagos em dobro ${cite(user, '140 euros')}.`
      : 'I cannot answer based on the provided context.',
  );
  const judge = scripted((system, user) =>
    system.includes('REFERENCE') ? '5' : user.includes('LLM generation: São 26 dias') ? 'yes' : 'no',
  );

  it('stores the documents, asks each question and judges each claim against what it cites', async () => {
    const pool = await getPool();

    const cases = await askQuestions({ pool, embedder, llmProvider: model, judge }, set);

    expect(cases).toMatchObject([
      {
        id: 'days',
        refused: false,
        correct: true,
        claims: [
          { text: 'São 26 dias.', passages: ['São 26 dias de férias por ano.'], supported: true },
          { text: 'Eles são pagos em dobro.', passages: ['O limite é de 140 euros por noite.'], supported: false },
        ],
      },
      { id: 'paris', refused: true, correct: null, claims: [] },
    ]);
    expect([...cases[0]!.retrieved].sort()).toEqual(['hotel', 'leave']);

    const agreement = await judgeLabelledClaims(judge, [
      { id: 'a', language: 'pt', question: 'q', claim: 'São 26 dias.', passages: ['26'], supported: true, labelled_by: 'reader-1' },
      { id: 'b', language: 'pt', question: 'q', claim: 'outra', passages: ['26'], supported: true, labelled_by: 'reader-1' },
      { id: 'c', language: 'pt', question: 'q', claim: 'sem leitura', passages: ['26'], supported: null, labelled_by: null },
    ]);
    const text = renderReport({ k: 5, languages: { pt: scoreAnswers(cases, 5) } }, agreement, { pt: cases });
    expect(text).toMatch(/\| pt \| 1\.000 \|.*\| 1 of 1 \(100%\) \| 0 of 1 \(0%\) \| 1 of 1 \(100%\) \| 1 of 2 \(50%\) \| 0 of 2 \(0%\) \| 0 of 1 \(0%\) \|/u);
    expect(text).toContain('- pt, days: with an unsupported claim 1 of 1. "São 26 dias');
    expect(text).toContain('agree on 1 of 2 (50%)');
    expect(text).toContain('rejected 1 that the reader accepted');
    expect(text).toContain('Labelled by reader-1.');
    expect(text).toContain('- pt, b: the judge rejected "outra"');

    const unsigned = { id: 'd', language: 'pt', question: 'q', claim: 'x', passages: ['26'], supported: true, labelled_by: null };
    await expect(judgeLabelledClaims(judge, [unsigned])).rejects.toThrow('pt/d does not say who gave it');
  });

  it('runs several attempts at once and leaves nothing in the database', async () => {
    const pool = await getPool();

    await Promise.all(
      Array.from({ length: 3 }, () => askQuestions({ pool, embedder, llmProvider: model, judge }, set)),
    );

    const left = await pool.query(`SELECT (SELECT count(*) FROM documents) + (SELECT count(*) FROM collections) AS n`);
    expect(Number((left.rows as { n: string }[])[0]!.n)).toBe(0);
  });

  it('replaces the system prompt and leaves the question as it is', async () => {
    const echo = withSystemPrompt(scripted((system, user) => `${system} | ${user}`), 'Another prompt.');

    const { text } = await echo.generate([
      { role: 'system', content: 'The prompt of the product.' },
      { role: 'user', content: 'Question: Q' },
    ]);

    expect(text).toBe('Another prompt. | Question: Q');
  });

  it('refuses a set whose question names an unknown document or has only half of the answer', () => {
    const [days] = set.questions;
    expect(() => checkAnswerSet({ ...set, questions: [{ ...days!, documents: ['gone'] }] })).toThrow(/'gone'/u);
    expect(() => checkAnswerSet({ ...set, questions: [{ ...days!, answer: null }] })).toThrow(/or neither/u);
  });
});
