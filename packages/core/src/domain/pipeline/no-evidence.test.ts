/** What a question gets when the documents have no answer to it, in both endpoints (#364). */
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import type { ScoredChunk } from 'looprag-contract/chunk';

import type { LlmProvider } from '../llm-providers/types.js';

import { EVIDENCE_PROMPT } from './_internal/evidence.js';
import { REFUSAL_ANSWER } from './_internal/prompt.js';
import { questionLanguage } from './_internal/refusal.js';
import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import type { AnswerDelta, PipelineDeps } from './types.js';

const PASSAGE: ScoredChunk = {
  id: 'chk_aaaaaaaaaaaaaaaaaabc1234',
  text: 'The hotel limit is 140 euros.',
  score: 0.4,
  index: 0,
  metadata: {},
  document_id: 'doc_1',
  document_name: 'travel',
  document_metadata: {},
  links: {},
  content_type: 'text',
};
const IN_PORTUGUESE = 'Não consigo responder com base nos documentos.';
const IN_SPANISH = 'No puedo responder con base en los documentos.';

function setup(pieces: string[], found: ScoredChunk[] = [PASSAGE]) {
  const llmProvider = {
    // It chooses the passage, and then answers with the pieces.
    generate: vi.fn<LlmProvider['generate']>(([system]) =>
      Promise.resolve({ text: system!.content === EVIDENCE_PROMPT ? 'USE: abc1234' : pieces.join(''), finishReason: 'stop', raw: null }),
    ),
    generateStream: vi.fn(async function* () {
      for (const text of pieces) yield { text };
    }),
  };
  const grader = { gradeGroundedness: vi.fn(() => Promise.resolve(false)), gradeRelevance: vi.fn(() => Promise.resolve(true)) };
  const deps = { pool: { query: () => Promise.resolve({ rows: [] }) }, retriever: { retrieve: () => Promise.resolve(found) }, llmProvider, grader } as unknown as PipelineDeps;
  return { deps, llmProvider, grader };
}

async function read(stream: AsyncIterable<AnswerDelta>) {
  const events: AnswerDelta[] = [];
  for await (const event of stream) events.push(event);
  const pieces = events.flatMap((e) => (e.type === 'delta' ? [e.text] : []));
  const citations = events.find((e) => e.type === 'citations');
  const done = events.find((e) => e.type === 'done');
  return { pieces, citations, done };
}

const REFUSAL_IN_PIECES = ['', '"I cannot', ' answer based', ' on the provided', ' context."', '\n'];

describe('a question the documents do not answer', () => {
  it.each([
    ['How many days of parental leave do I get?', REFUSAL_ANSWER],
    ['Quantos dias de licença eu tenho?', IN_PORTUGUESE],
    ['¿Cuántos días de permiso tengo?', IN_SPANISH],
  ])('%s', async (question, refusal) => {
    const whole = await answerImpl(setup(REFUSAL_IN_PIECES).deps, question);
    expect(whole).toMatchObject({ status: 'completed', outcome: 'no_evidence', answer: refusal, citations: [] });
    expect(whole.retrieved_chunks).toEqual([PASSAGE]);

    const streamed = await read(answerStreamImpl(setup(REFUSAL_IN_PIECES).deps, question));
    expect(streamed.pieces).toEqual([refusal]);
    expect(streamed.citations).toMatchObject({ citations: [], retrieved_chunks: [PASSAGE] });
    expect(streamed.done).toMatchObject({ outcome: 'no_evidence' });
  });

  it('is recognized when the model explains itself first', async () => {
    const pieces = ['The context does not say it [abc1234].', ' ', REFUSAL_ANSWER];

    const whole = await answerImpl(setup(pieces).deps, 'Quantos dias de licença eu tenho?');
    expect(whole).toMatchObject({ outcome: 'no_evidence', answer: IN_PORTUGUESE, citations: [] });

    // The stream has already shown the explanation, so its text and its citation stay.
    const streamed = await read(answerStreamImpl(setup(pieces).deps, 'Quantos dias de licença eu tenho?'));
    expect(streamed.pieces).toEqual(pieces);
    expect(streamed.citations).toMatchObject({ citations: [{ chunk_id: PASSAGE.id }] });
    expect(streamed.done).toMatchObject({ outcome: 'no_evidence' });
  });

  it('does not call the model when the search finds nothing', async () => {
    const { deps, llmProvider, grader } = setup(['Made up.'], []);

    const whole = await answerImpl(deps, 'Quantos dias de licença eu tenho?', { self_check: true });
    const streamed = await read(answerStreamImpl(deps, 'Quantos dias de licença eu tenho?', { self_check: true }));

    expect(whole).toMatchObject({ outcome: 'no_evidence', answer: IN_PORTUGUESE, retrieved_chunks: [] });
    expect(whole.usage).toBeUndefined();
    expect(streamed.pieces).toEqual([IN_PORTUGUESE]);
    expect(streamed.done).toMatchObject({ outcome: 'no_evidence' });
    expect(llmProvider.generate).not.toHaveBeenCalled();
    expect(llmProvider.generateStream).not.toHaveBeenCalled();
    expect(grader.gradeGroundedness).not.toHaveBeenCalled();
  });

  it('is not checked against the passages, because it claims nothing', async () => {
    const { deps, llmProvider, grader } = setup(REFUSAL_IN_PIECES);

    const whole = await answerImpl(deps, 'How many days?', { self_check: true });
    const streamed = await read(answerStreamImpl(deps, 'How many days?', { self_check: true }));

    expect(whole.confidence).toBeUndefined();
    expect(streamed.done).not.toHaveProperty('confidence');
    // The choice of the passages, for each of the two, and the refusal itself.
    expect(llmProvider.generate).toHaveBeenCalledTimes(3);
    expect(grader.gradeGroundedness).not.toHaveBeenCalled();
  });

  it('is what the second attempt of self_check may end in', async () => {
    const { deps, llmProvider, grader } = setup(['The limit is 300 euros [abc1234].']);
    llmProvider.generate
      .mockResolvedValueOnce({ text: 'USE: abc1234', finishReason: 'stop', raw: null })
      .mockResolvedValueOnce({ text: 'The limit is 300 euros [abc1234].', finishReason: 'stop', raw: null })
      .mockResolvedValueOnce({ text: REFUSAL_ANSWER, finishReason: 'stop', raw: null });

    const whole = await answerImpl(deps, 'Qual é o limite?', { self_check: true });

    expect(whole).toMatchObject({ outcome: 'no_evidence', answer: IN_PORTUGUESE, citations: [] });
    expect(whole.confidence).toBeUndefined();
    expect(grader.gradeGroundedness).toHaveBeenCalledTimes(1);
  });
});

describe('a question the documents answer', () => {
  it.each([
    [['The limit', ' is 140 euros', ' [abc1234].'], ['The limit', ' is 140 euros', ' [abc1234].']],
    [['I can', ' confirm', ' it.'], ['I can confirm', ' it.']],
    [[REFUSAL_ANSWER, ' But it is', ' 5 days.'], [`${REFUSAL_ANSWER} But it is`, ' 5 days.']],
    [['上限は', '140ユーロ'], ['上限は', '140ユーロ']],
    [['I cannot'], ['I cannot']],
    [['140', ' €'], ['140 €']],
  ])('passes on every piece of %j', async (pieces, delivered) => {
    const streamed = await read(answerStreamImpl(setup(pieces).deps, 'What is the limit?'));
    expect(streamed.pieces).toEqual(delivered);
    expect(streamed.done).toMatchObject({ outcome: 'answered' });

    const whole = await answerImpl(setup(pieces).deps, 'What is the limit?');
    expect(whole).toMatchObject({ outcome: 'answered', answer: pieces.join('') });
  });
});

describe('questionLanguage', () => {
  const questions = (['answers-v1', 'answers-holdout'] as const).flatMap((set) =>
    (['en', 'pt'] as const).flatMap((language) => {
      const file = new URL(`../../../eval/fixtures/${set}/${language}.json`, import.meta.url);
      const { questions: all } = JSON.parse(readFileSync(file, 'utf8')) as { questions: { question: string }[] };
      return all.map(({ question }) => ({ question, language }));
    }),
  );

  it('knows the language of the questions of the answer sets, except one with no word of only one language', () => {
    expect(questions.length).toBeGreaterThan(100);
    const missed = questions.filter((q) => questionLanguage(q.question) !== q.language).map((q) => q.question);
    expect(missed).toEqual(['A garantia cobre a bateria?']);
  });

  it.each([
    ['¿Cuál es el límite de hotel en París?', 'es'],
    ['como cancelo mi plan', 'es'],
    ['cuantos dias de vacaciones hay por año', 'es'],
    ['Quién aprueba los gastos de viaje?', 'es'],
    ['configuraciones del servidor', 'es'],
    ['como cancelo o meu plano', 'pt'],
    ['configurações do servidor', 'pt'],
    ['quantos dias de ferias eu tenho por ano', 'pt'],
    ['refund policy', 'en'],
    ['Do I pay a fee?', 'en'],
    ['Wie viele Urlaubstage habe ich?', 'en'],
    ['', 'en'],
  ])('%s', (question, language) => {
    expect(questionLanguage(question)).toBe(language);
  });
});
