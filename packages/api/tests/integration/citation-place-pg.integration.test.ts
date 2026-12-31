/** A citation opens its passage: the version, the place and the page (#363). */
import type { Answer } from 'looprag-contract/answer';
import { createAnswerPipeline } from 'looprag-core/pipeline';
import { createHybridRetriever } from 'looprag-core/retrievers';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { selectEmbedder } from '../../src/server/providers/embedder-selection.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';
import { makePdf, proseLines } from '../support/pdf.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_places';
const logger = { info: () => undefined, error: () => undefined };

describeIntegration('the place of a citation', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let call: TestCall;

  beforeEach(async () => {
    pool = await getPool();
    await seedWorkspaceCollection(WS, COL);
    // Cites every passage that it reads.
    const generate = (messages: { content: string }[]) =>
      Promise.resolve({ text: [...messages.at(-1)!.content.matchAll(/^\[[a-z0-9]{7,8}\]/gm)].join(' ') });
    const embedder = selectEmbedder({ env: {} });
    const pipeline = createAnswerPipeline({
      pool, loader: {}, chunker: {}, embedder,
      retriever: createHybridRetriever({ pool, embedder }),
      llmProvider: { provider: 'stub', model: 'stub', generate },
    } as unknown as Parameters<typeof createAnswerPipeline>[0]);
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue, pipeline }, { userId: 'usr_ana', keyId: 'key_ana' });
  });

  const index = async (id: string): Promise<void> => {
    await createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({ pool, env: { ...process.env, OPENAI_API_KEY: undefined }, logger }),
      logger,
    })({ id: 'job_1', data: { doc_id: id, workspace_id: WS } });
    expect((await call('GET', `/v1/documents/${id}`)).body.status).toBe('ready');
  };
  const ask = async (question: string): Promise<Answer['citations']> => {
    const { status, body } = await call('POST', '/v1/answers', { question, collection_id: COL });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.citations).not.toHaveLength(0);
    return body.citations as Answer['citations'];
  };
  const save = (id: string, content: string) => call('PUT', `/v1/wiki/pages/${id}`, { content }, { 'if-match': '*' });
  /** At its second version, which the next save of the same person takes the place of. */
  const page = async (content: string): Promise<string> => {
    const id = (await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'rules.md', content: 'Draft.' })).body.id as string;
    await save(id, content);
    return id;
  };
  const versionText = async (id: string, version: number) => (await call('GET', `/v1/wiki/pages/${id}/versions/${String(version)}`)).body.content as string;

  it('still has its passage after the page is edited', async () => {
    const id = await page(`---\ntags: [money]\n---\n# Refunds\n\n${proseLines('refund', 40).join('\n\n')}`);
    await index(id);
    const cited = await ask('refund');
    await save(id, 'Nothing of before.');
    await index(id);
    for (const { version, span, quote } of cited) {
      expect(version).toBe(2);
      expect((await versionText(id, version!)).slice(span!.start, span!.end)).toBe(quote);
      expect(quote).toContain('refund');
    }
    expect((await call('GET', `/v1/wiki/pages/${id}/versions`)).body.items).toHaveLength(3);
  });

  it('has no place when the version it was read from is gone, and keeps the quote', async () => {
    const id = await page('The refund takes ten days.');
    await index(id);
    // Saved, and not indexed yet: the search still has the passage of the version before.
    await save(id, 'The refund takes twelve days.');
    const [citation] = await ask('refund');
    expect(citation).toMatchObject({ document_id: id, quote: 'The refund takes ten days.' });
    expect(citation).not.toHaveProperty('version');
    expect(citation).not.toHaveProperty('span');
  });

  it.each(['fast', 'hi_res'])('has the page of a PDF (%s)', async (mode) => {
    const form = new FormData();
    const pages = ['travel', 'refund', 'laptop', 'holiday'];
    form.set('file', new File([new Uint8Array(makePdf(pages.map((about) => proseLines(about, 30))))], 'rules.pdf', { type: 'application/pdf' }));
    form.set('collection_id', COL);
    form.set('ingest_mode', mode);
    const { status, body } = await call('POST', '/v1/documents', form);
    expect(status).toBe(202);
    await index(body.id);
    const text = (await call('GET', `/v1/documents/${body.id}`)).body.metadata.raw_content as string;
    for (const [n, about] of pages.entries()) {
      const cited = await ask(about);
      expect(cited.some(({ page: first = 0, last_page: last = first }) => first <= n + 1 && n + 1 <= last)).toBe(true);
      for (const { page: first, last_page: last, span, quote } of cited) {
        expect(text.slice(span!.start, span!.end)).toBe(quote);
        const named = pages.map((other, at) => (quote!.includes(`The ${other} rule`) ? at + 1 : 0)).filter((at) => at > 0);
        expect([first, last ?? first]).toEqual([named[0], named.at(-1)]);
      }
    }
  });
});
