/** Deleting, restoring and removing for good, over HTTP and on the real database (#345). */
import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { purgeExpiredTrash } from '../../src/server/queue/trash-purge.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_trash';
const TEXT = 'refunds take five working days';
const passageOf = (documentId: string): string => documentId.replace(/^[a-z]+_/, 'chk_');

describeIntegration('the trash', () => {
  setupCleanDb({ beforeEach, afterAll });
  const embedder = createStubEmbedder({ dimensions: 1536 });
  let pool: Pool;
  let call: TestCall;
  let queue: ReturnType<typeof createRecordingQueue>;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    queue = createRecordingQueue();
    call = await createWorkspaceClient(WS, { queue: queue.queue, embedder });
  });

  /** A page with one indexed passage, as the worker leaves it. */
  const createPage = async (name: string, content = TEXT, collection = COL): Promise<string> => {
    const created = await call('POST', '/v1/wiki/pages', { collection_id: collection, name, content });
    const id = created.body.id as string;
    await pool.query(
      'INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ($1, $2, $3, $4, 0, $5)',
      [passageOf(id), id, collection, WS, content],
    );
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ($1, $2, 'stub', 'stub', 1536, $3::vector)`,
      [`emb_${id}`, passageOf(id), `[${(await embedder.embed(content)).join(',')}]`],
    );
    await pool.query("UPDATE documents SET status = 'ready' WHERE id = $1", [id]);
    return id;
  };

  const retrieved = async (strategy: string, collection = COL): Promise<string[]> => {
    const res = await call('POST', '/v1/retrievals', { query: TEXT, collection_id: collection, strategy, top_k: 10 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.results as { document_id: string }[]).map((chunk) => chunk.document_id).sort();
  };
  const ids = (items: { id: string }[]): string[] => items.map((item) => item.id).sort();
  const found = async (): Promise<string[]> => ids((await call('POST', '/v1/search', { query: 'refunds working' })).body.items);
  /** Every place a page can be seen, by the pages it shows. */
  const visible = async (collection = COL): Promise<Record<string, string[]>> => ({
    pages: ids((await call('GET', `/v1/wiki/pages?collection_id=${collection}`)).body.items),
    documents: ids((await call('GET', `/v1/documents?collection_id=${collection}`)).body.items),
    search: await found(),
    vector: await retrieved('vector', collection),
    keyword: await retrieved('keyword', collection),
  });
  const everywhere = (...pages: string[]): Record<string, string[]> => {
    const sorted = pages.sort();
    return { pages: sorted, documents: sorted, search: sorted, vector: sorted, keyword: sorted };
  };
  const trash = async (): Promise<{ id: string; kind: string }[]> => (await call('GET', '/v1/trash')).body.items;
  const rowsOf = async (id: string): Promise<number[]> => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM documents WHERE id = $1
       UNION ALL SELECT count(*)::int FROM document_contents WHERE document_id = $1
       UNION ALL SELECT count(*)::int FROM chunks WHERE document_id = $1
       UNION ALL SELECT count(*)::int FROM embeddings WHERE chunk_id = 'chk_' || split_part($1, '_', 2)`,
      [id],
    );
    return rows.map((row) => row.n);
  };

  it('hides a deleted page from every list and search at once, and brings it back whole', async () => {
    const page = await createPage('refunds.md');
    const other = await createPage('other.md');
    expect(await visible()).toEqual(everywhere(page, other));

    expect((await call('DELETE', `/v1/documents/${page}`)).status).toBe(204);
    expect(await visible()).toEqual(everywhere(other));
    for (const path of [`/v1/wiki/pages/${page}`, `/v1/wiki/pages/${page}/versions`, `/v1/documents/${page}`, `/v1/chunks/${passageOf(page)}`]) {
      expect((await call('GET', path)).status).toBe(404);
    }
    expect((await call('PUT', `/v1/wiki/pages/${page}`, { content: 'x' })).status).toBe(404);
    expect((await call('DELETE', `/v1/documents/${page}`)).status).toBe(404);

    const [item] = await trash();
    expect(item).toMatchObject({ id: page, kind: 'page', name: 'refunds.md', collection_id: COL });
    const jobs = queue.sent.length;
    expect((await call('POST', `/v1/trash/${page}/restore`)).status).toBe(200);
    expect(await visible()).toEqual(everywhere(page, other));
    expect(await trash()).toEqual([]);
    // It was indexed, so nothing is paid for again.
    expect(queue.sent).toHaveLength(jobs);
  });

  it('brings back the versions of a page', async () => {
    const page = await createPage('refunds.md', 'one');
    await call('PUT', `/v1/wiki/pages/${page}`, { content: 'two' });
    await call('DELETE', `/v1/documents/${page}`);
    await call('POST', `/v1/trash/${page}/restore`);
    const { items } = (await call('GET', `/v1/wiki/pages/${page}/versions`)).body;
    expect(items.map((version: { version: number }) => version.version)).toEqual([2, 1]);
    expect((await call('GET', `/v1/wiki/pages/${page}/versions/1`)).body.content).toBe('one');
  });

  it('drops the answers kept from before a page was deleted', async () => {
    const page = await createPage('refunds.md');
    const before = await pool.query<{ e: number }>('SELECT cache_epoch AS e FROM collections WHERE id = $1', [COL]);
    await call('DELETE', `/v1/documents/${page}`);
    const after = await pool.query<{ e: number }>('SELECT cache_epoch AS e FROM collections WHERE id = $1', [COL]);
    expect(after.rows[0]?.e).toBeGreaterThan(before.rows[0]?.e ?? 0);
  });

  it('indexes a page again when it was deleted before its passages were ready', async () => {
    const page = await createPage('refunds.md');
    await pool.query("UPDATE documents SET status = 'processing' WHERE id = $1", [page]);
    await call('DELETE', `/v1/documents/${page}`);
    await call('POST', `/v1/trash/${page}/restore`);
    expect((await call('GET', `/v1/documents/${page}`)).body.status).toBe('pending');
    expect(queue.sent.filter((job) => job.docId === page)).toHaveLength(2);
    expect((await pool.query('SELECT 1 FROM chunks WHERE document_id = $1', [page])).rowCount).toBe(0);
  });

  it('takes a collection and its documents to the trash as one item, and back', async () => {
    const earlier = await createPage('earlier.md');
    const page = await createPage('refunds.md');
    await call('DELETE', `/v1/documents/${earlier}`);

    expect((await call('DELETE', `/v1/collections/${COL}`)).status).toBe(204);
    expect((await call('GET', `/v1/collections/${COL}`)).status).toBe(404);
    expect(await found()).toEqual([]);
    expect((await call('GET', `/v1/documents/${page}`)).status).toBe(404);
    expect((await trash()).map(({ id, kind }) => [id, kind])).toEqual([[COL, 'collection'], [earlier, 'page']]);
    expect((await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'new.md', content: 'x' })).status).toBe(404);
    const refused = await call('POST', `/v1/trash/${earlier}/restore`);
    expect([refused.status, refused.body.error]).toEqual([409, 'collection_in_trash']);

    expect((await call('POST', `/v1/trash/${COL}/restore`)).status).toBe(200);
    expect(await visible()).toEqual(everywhere(page));
    // The page deleted before the collection is still where the person left it.
    expect(ids(await trash())).toEqual([earlier]);
  });

  it('frees the name of a deleted collection, and does not restore over the new one', async () => {
    const first = await call('POST', '/v1/collections', { name: 'Support' });
    await call('DELETE', `/v1/collections/${first.body.id as string}`);
    const second = await call('POST', '/v1/collections', { name: 'Support' });
    expect(second.status).toBe(201);
    const refused = await call('POST', `/v1/trash/${first.body.id as string}/restore`);
    expect([refused.status, refused.body.error]).toEqual([409, 'name_taken']);
  });

  it('removes a page for good at once when asked, live or in the trash', async () => {
    const live = await createPage('a.md');
    const deleted = await createPage('b.md');
    expect(await rowsOf(live)).toEqual([1, 1, 1, 1]);
    expect((await call('DELETE', `/v1/documents/${live}?permanent=true`)).status).toBe(204);
    await call('DELETE', `/v1/documents/${deleted}`);
    expect((await call('DELETE', `/v1/trash/${deleted}`)).status).toBe(204);
    expect([await rowsOf(live), await rowsOf(deleted)]).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]);
    expect(await trash()).toEqual([]);
  });

  it('removes a collection for good at once when asked, live or in the trash', async () => {
    const page = await createPage('a.md');
    expect((await call('DELETE', `/v1/collections/${COL}?permanent=true`)).status).toBe(204);
    expect(await rowsOf(page)).toEqual([0, 0, 0, 0]);

    await seedWorkspaceCollection(WS, 'col_second');
    const second = await createPage('a.md', TEXT, 'col_second');
    await call('DELETE', '/v1/collections/col_second');
    expect((await call('DELETE', '/v1/trash/col_second')).status).toBe(204);
    expect(await rowsOf(second)).toEqual([0, 0, 0, 0]);
  });

  it('removes what has been there for more than 30 days, and nothing else', async () => {
    const [live, recent, old, inOldCollection] = [
      await createPage('live.md'),
      await createPage('recent.md'),
      await createPage('old.md'),
      await (async () => {
        await seedWorkspaceCollection(WS, 'col_old');
        return createPage('a.md', TEXT, 'col_old');
      })(),
    ];
    for (const id of [recent, old]) await call('DELETE', `/v1/documents/${id}`);
    await call('DELETE', '/v1/collections/col_old');
    const age = async (days: number, id: string): Promise<void> => {
      for (const table of ['documents', 'collections']) {
        const owner = table === 'documents' ? 'collection_id' : 'id';
        await pool.query(
          `UPDATE ${table} SET deleted_at = deleted_at - make_interval(days => $1) WHERE id = $2 OR (${owner} = $2)`,
          [days, id],
        );
      }
    };
    await age(29, recent);
    await age(31, old);
    await age(31, 'col_old');

    expect(await purgeExpiredTrash(pool)).toBe(3);
    expect(await Promise.all([live, recent, old, inOldCollection].map(rowsOf))).toEqual([
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect((await pool.query("SELECT 1 FROM collections WHERE id = 'col_old'")).rowCount).toBe(0);
  });

  it('is not there for another workspace', async () => {
    const page = await createPage('refunds.md');
    await call('DELETE', `/v1/documents/${page}`);
    const other = await createWorkspaceClient('ws-other', { queue: queue.queue });
    expect((await other('GET', '/v1/trash')).body.items).toEqual([]);
    expect((await other('POST', `/v1/trash/${page}/restore`)).status).toBe(404);
    expect((await other('DELETE', `/v1/trash/${page}`)).status).toBe(404);
    expect(ids(await trash())).toEqual([page]);
  });

  it('keeps no trash for a document that is not a page', async () => {
    const doc = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'a.txt', content: 'one' });
    await call('DELETE', `/v1/documents/${doc.body.id as string}`);
    expect(await rowsOf(doc.body.id as string)).toEqual([0, 0, 0, 0]);
    // The same text can be sent again.
    expect((await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'a.txt', content: 'one' })).status).toBe(202);
  });
});
