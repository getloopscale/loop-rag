/** The questions without an answer and the feedback of the readers, against PostgreSQL (#377). */
import type { Answer } from 'looprag-contract/answer';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { purgeAskedQuestions } from '../../src/server/store/asked-questions.js';

import { closePool, getPool, truncateAll } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WORKSPACE = 'ws_questions';
const CITED = { document_id: 'doc_rules', chunk_id: 'chk_1' };

let answers = 0;
/** It has an answer for "refund", and for nothing else. */
const pipeline = {
  answer: (question: string, opts: AnswerOptions): Promise<Answer> => {
    answers += 1;
    const answered = question.includes('refund');
    const now = new Date().toISOString();
    return Promise.resolve({
      id: `ans_${String(answers).padStart(24, '0')}`, status: 'completed', answer: answered ? 'In ten days.' : 'No answer.',
      outcome: answered ? 'answered' : 'no_evidence', citations: answered ? [CITED, CITED] : [], retrieved_chunks: [],
      ...((opts.previous_turns?.length ?? 0) > 0 ? { searched_question: `standalone: ${question}` } : {}),
      trace_id: 'trc_000000000000000000000000', created_at: now, updated_at: now,
    } as Answer);
  },
  async *answerStream() {
    yield await Promise.resolve({ type: 'delta', text: 'No answer.' });
    yield { type: 'citations', citations: [], retrieved_chunks: [] };
    yield { type: 'done', id: 'ans_streamed0000000000000000', trace_id: 'trc_1', created_at: '', outcome: 'no_evidence', has_sources: false };
  },
} as unknown as Pipeline;

describeIntegration('the questions that a workspace keeps', () => {
  let ana: TestCall;
  let bia: TestCall;

  beforeEach(async () => {
    await truncateAll();
    await seedWorkspaceCollection(WORKSPACE, 'col_questions');
    ana = await createWorkspaceClient(WORKSPACE, { pipeline }, { userId: 'usr_ana' });
    bia = await createWorkspaceClient(WORKSPACE, { pipeline }, { userId: 'usr_bia' });
  });
  afterAll(closePool);

  const ask = async (call: TestCall, question: string, more: object = {}): Promise<string> => {
    const { status, body } = await call('POST', '/v1/answers', { question, collection_id: 'col_questions', ...more });
    expect(status).toBe(200);
    return body.id as string;
  };
  const keepFor = (days: number) => ana('PUT', '/v1/questions/settings', { retention_days: days });
  const unanswered = async (call = ana) => (await call('GET', '/v1/questions/unanswered')).body.items as Record<string, unknown>[];
  const stored = async (): Promise<number> =>
    (await (await getPool()).query<{ n: number }>('SELECT count(*)::int AS n FROM asked_questions')).rows[0]!.n;

  it('stores no question until the workspace turns it on', async () => {
    expect((await ana('GET', '/v1/questions/settings')).body).toEqual({ retention_days: 0 });
    const id = await ask(ana, 'Can I bring my dog?');
    expect(await stored()).toBe(0);
    expect((await ana('POST', `/v1/answers/${id}/feedback`, { helpful: false })).status).toBe(404);
  });

  it('counts the people who asked, and not how many times one asked', async () => {
    await keepFor(30);
    await ask(ana, 'Can I bring my dog?');
    await ask(ana, 'can i bring my dog');
    await ask(bia, 'Can I bring my DOG?!');
    await ask(ana, 'Where do I park?');
    await ask(ana, 'Where do I park?');
    await ask(ana, 'When does the refund arrive?');
    expect(await unanswered()).toMatchObject([
      { question: 'Can I bring my DOG?!', people: 2, times_asked: 3, collection_ids: ['col_questions'] },
      { question: 'Where do I park?', people: 1, times_asked: 2 },
    ]);
  });

  it('keeps a follow-up as the question that was searched, and one of the stream', async () => {
    await keepFor(30);
    await ask(ana, 'and my cat?', { previous_turns: [{ question: 'Can I bring my dog?', answer: 'No.' }] });
    await ana('POST', '/v1/answers/stream', { question: 'Where is the gym?', collection_id: 'col_questions' });
    expect((await unanswered()).map((item) => item['question']).sort()).toEqual(['Where is the gym?', 'standalone: and my cat?']);
  });

  it('stores the feedback with the answer and the documents that it cites, from the person who asked', async () => {
    await keepFor(30);
    const id = await ask(ana, 'When does the refund arrive?');
    expect((await bia('POST', `/v1/answers/${id}/feedback`, { helpful: true })).status).toBe(404);
    expect((await ana('POST', `/v1/answers/${id}/feedback`, { helpful: false })).status).toBe(204);
    expect((await ana('POST', `/v1/answers/${id}/feedback`, { helpful: 'no' })).status).toBe(422);
    const rated = await ana('GET', '/v1/questions/rated?helpful=false');
    expect(rated.body.items).toMatchObject([
      { answer_id: id, question: 'When does the refund arrive?', answer: 'In ten days.', helpful: false, document_ids: ['doc_rules'] },
    ]);
    expect((await ana('GET', '/v1/questions/rated?helpful=true')).body.items).toEqual([]);
  });

  it('removes what is past the retention, and the answers that nobody rated in a day', async () => {
    await keepFor(10);
    for (const question of ['old dog', 'new dog', 'old refund', 'rated refund']) {
      const id = await ask(ana, question);
      if (question === 'rated refund') await ana('POST', `/v1/answers/${id}/feedback`, { helpful: true });
    }
    const pool = await getPool();
    await pool.query("UPDATE asked_questions SET created_at = now() - interval '11 days' WHERE question = 'old dog'");
    await pool.query("UPDATE asked_questions SET created_at = now() - interval '2 days' WHERE question <> 'old dog'");
    expect(await purgeAskedQuestions(pool)).toBe(2);
    const { rows } = await pool.query<{ question: string }>('SELECT question FROM asked_questions ORDER BY question');
    expect(rows.map((row) => row.question)).toEqual(['new dog', 'rated refund']);

    await keepFor(0);
    expect(await stored()).toBe(0);
  });

  it('shows a workspace nothing of another, and the list only to who is in charge', async () => {
    await keepFor(30);
    await ask(ana, 'Can I bring my dog?');
    await seedWorkspaceCollection('ws_other', 'col_other');
    expect(await unanswered(await createWorkspaceClient('ws_other'))).toEqual([]);
    const member = await createWorkspaceClient(WORKSPACE, {}, { userId: 'usr_ana', role: 'member' });
    expect((await member('GET', '/v1/questions/unanswered')).status).toBe(403);
    expect((await member('PUT', '/v1/questions/settings', { retention_days: 5 })).status).toBe(403);
    expect((await ana('GET', '/v1/questions/unanswered?since=yesterday')).status).toBe(422);
  });

  it('tells apart the people that the platform asks for, and lets it read the list', async () => {
    const platform = await createWorkspaceClient(WORKSPACE, { pipeline }, {
      userId: null, role: 'member', scopes: ['rag:read', 'rag:write', 'rag:act-for-user'],
    });
    await platform('PUT', '/v1/questions/settings', { retention_days: 30 });
    const askAs = (user: string) =>
      platform('POST', '/v1/answers', { question: 'Can I bring my dog?' }, { 'x-loopscale-user-id': user });
    const { id } = (await askAs('usr_one')).body as { id: string };
    await askAs('usr_two');
    expect(await unanswered(platform)).toMatchObject([{ people: 2, times_asked: 2 }]);
    const rate = (user: string) =>
      platform('POST', `/v1/answers/${id}/feedback`, { helpful: false }, { 'x-loopscale-user-id': user });
    expect((await rate('usr_two')).status).toBe(404);
    expect((await rate('usr_one')).status).toBe(204);
  });

  it('has an own id for each person when the answer comes from the cache', async () => {
    const { createMemoryCache } = await import('looprag-core/caches');
    const cache = createMemoryCache();
    ana = await createWorkspaceClient(WORKSPACE, { pipeline, cache }, { userId: 'usr_ana' });
    bia = await createWorkspaceClient(WORKSPACE, { pipeline, cache }, { userId: 'usr_bia' });
    await keepFor(30);
    const before = answers;
    const ids = [await ask(ana, 'Can I bring my dog?'), await ask(bia, 'Can I bring my dog?')];
    expect(answers - before).toBe(1);
    expect(new Set(ids).size).toBe(2);
    expect(await unanswered()).toMatchObject([{ people: 2 }]);
  });
});
