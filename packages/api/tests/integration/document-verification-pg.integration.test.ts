/** Who answers for a document, and until when its text was said to be right (#373). */
import type { Answer } from 'looprag-contract/answer';
import type { Pipeline } from 'looprag-core/pipeline';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_verification';
const NEXT_YEAR = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
const UNVERIFIED = { state: 'unverified', verified_by: null, verified_at: null, verified_until: null };

describeIntegration('a verified document', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;
  let id: string;
  let cited: string[];

  const pipeline = {
    answer: () => {
      const now = new Date().toISOString();
      const citations = cited.map((document_id) => ({ document_id, chunk_id: 'chk_1' }));
      return Promise.resolve({ id: `ans_${'a'.repeat(24)}`, status: 'completed', answer: 'a', outcome: 'answered', citations, retrieved_chunks: [], trace_id: 'trc_1', created_at: now, updated_at: now } as Answer);
    },
    async *answerStream() {
      yield await Promise.resolve({ type: 'citations', citations: cited.map((document_id) => ({ document_id, chunk_id: 'chk_1' })), retrieved_chunks: [] });
      yield { type: 'done', id: 'ans_1', trace_id: 'trc_1', created_at: '', outcome: 'answered', has_sources: true };
    },
  } as unknown as Pipeline;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue, pipeline }, { userId: 'usr_ana' });
    id = (await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'refunds.md', content: 'Ten days.' })).body.id;
    cited = [id];
  });

  const read = async () => (await call('GET', `/v1/documents/${id}`)).body;
  const verify = (version = 1, until = NEXT_YEAR) => call('PUT', `/v1/documents/${id}/verification`, { version, until });
  const letTheDatePass = async () =>
    (await getPool()).query("UPDATE documents SET verified_until = now() - interval '1 minute' WHERE id = $1", [id]);

  it('has the person and the date', async () => {
    const before = await read();
    expect(before).toMatchObject({ verification: UNVERIFIED, owner_id: null });
    expect((await verify()).status).toBe(200);
    const after = await read();
    expect(after.verification).toMatchObject({ state: 'verified', verified_by: 'usr_ana', verified_until: NEXT_YEAR });
    // Nothing of the document changed.
    expect(after).toMatchObject({ version: before.version, updated_at: before.updated_at });
  });

  it('is unverified by another text, and not by other tags or another name', async () => {
    await verify();
    await call('PUT', `/v1/wiki/pages/${id}`, { content: '---\ntags: [money]\n---\nTen days.' }, { 'if-match': '*' });
    await call('PATCH', `/v1/documents/${id}`, { name: 'money back.md', metadata: { team: 'support' } });
    expect((await read()).verification.state).toBe('verified');
    await call('PUT', `/v1/wiki/pages/${id}`, { content: 'Twelve days.' }, { 'if-match': '*' });
    expect((await read()).verification).toEqual(UNVERIFIED);
  });

  it('is due for review once the date passes, with no job', async () => {
    await verify();
    await letTheDatePass();
    expect((await read()).verification).toMatchObject({ state: 'review_due', verified_by: 'usr_ana' });
    expect((await call('GET', '/v1/documents?verification=review_due')).body.items).toHaveLength(1);
    expect((await call('GET', '/v1/documents?verification=verified')).body.items).toHaveLength(0);
  });

  it('refuses a version that is not the one of now, a date that passed, and an agent', async () => {
    expect((await verify(2)).status).toBe(409);
    expect((await verify(1, '2020-01-01T00:00:00Z')).status).toBe(422);
    const agent = await createWorkspaceClient(WS, {}, { agentId: 'agt_1' });
    expect((await agent('PUT', `/v1/documents/${id}/verification`, { version: 1, until: NEXT_YEAR })).status).toBe(403);
    const other = await createWorkspaceClient('ws_other');
    expect((await other('PUT', `/v1/documents/${id}/verification`, { version: 1, until: NEXT_YEAR })).status).toBe(404);
    expect((await read()).verification).toEqual(UNVERIFIED);
  });

  it('can lose the verification', async () => {
    await verify();
    expect((await call('DELETE', `/v1/documents/${id}/verification`)).body.verification).toEqual(UNVERIFIED);
  });

  it('is in the list by state and by owner, with the total', async () => {
    const file = (await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'other', content: 'Other.' })).body.id as string;
    expect((await call('PATCH', `/v1/documents/${file}`, { owner_id: 'usr_bia' })).body.owner_id).toBe('usr_bia');
    await verify();
    const list = async (query: string) => {
      const { body, headers } = await call('GET', `/v1/documents?${query}`);
      return { ids: body.items.map((item: { id: string }) => item.id), total: headers.get('X-Total-Count') };
    };
    expect(await list('verification=verified')).toEqual({ ids: [id], total: '1' });
    expect(await list('verification=unverified')).toEqual({ ids: [file], total: '1' });
    expect(await list('owner_id=usr_bia')).toEqual({ ids: [file], total: '1' });
    expect((await call('GET', '/v1/documents?verification=maybe')).status).toBe(400);
    expect((await call('PATCH', `/v1/documents/${file}`, { owner_id: null })).body.owner_id).toBeNull();
  });

  it('shows its state in the search and in each citation, also of an answer from the cache', async () => {
    await verify();
    expect((await call('POST', '/v1/search', { query: 'refunds' })).body.items).toMatchObject([{ id, verification: 'verified' }]);
    const ask = async () => (await call('POST', '/v1/answers', { question: 'When?', collection_id: COL })).body.citations;
    expect(await ask()).toEqual([{ document_id: id, chunk_id: 'chk_1', verification: 'verified' }]);
    await letTheDatePass();
    expect(await ask()).toMatchObject([{ verification: 'review_due' }]);
    expect((await call('POST', '/v1/answers/stream', { question: 'When?', collection_id: COL })).body).toContain('"verification":"review_due"');
  });
});
