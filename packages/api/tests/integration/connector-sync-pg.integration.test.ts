/** The runs of a connection against PostgreSQL: what it reads, repeats, removes and shows (#378, #379). */
import type { Connector, SourceOrigin, SourceRef } from 'looprag-core/connectors';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { syncConnection, type ConnectorSyncDeps } from '../../src/server/connectors/connector-sync.js';
import { sendDueSyncs } from '../../src/server/queue/connector-schedule.js';
import { createPostgresConnectionItems } from '../../src/server/store/connection-items.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { closePool, getPool, truncateAll } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WORKSPACE = 'ws_sync';
const COLLECTION = 'col_sync';

class SourceError extends Error {
  constructor(readonly status: number) {
    super(`the source answered ${String(status)} token=do-not-show`);
  }
}

/** A source in memory. `broken` has the status that each item answers with. */
function fakeSource(items: Record<string, string>) {
  const state = { items: { ...items }, hidden: new Set<string>(), broken: new Map<string, number>(), listing: 0, isComplete: true, fetched: [] as string[], origin: {} as SourceOrigin };
  const connector: Connector = {
    providerId: 'zendesk',
    discover: async () => {
      if (state.listing !== 0) throw new SourceError(state.listing);
      const refs = Object.entries(state.items)
        .filter(([id]) => !state.hidden.has(id))
        .map(([id, text]): SourceRef => ({ externalId: id, name: `Article ${id}`, mimeType: 'text/plain', version: text, origin: state.origin }));
      return { sources: (async function* () { yield* refs; })(), nextCursor: '', isComplete: () => state.isComplete };
    },
    fetch: async ({ externalId }) => {
      state.fetched.push(externalId);
      const status = state.broken.get(externalId) ?? (externalId in state.items ? 0 : 404);
      if (status !== 0) throw new SourceError(status);
      return { text: state.items[externalId]!, mimeType: 'text/plain' };
    },
  };
  return { state, connector };
}

const articles = (count: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: count }, (_, n) => [`a${String(n + 1).padStart(2, '0')}`, `text ${String(n + 1)}`]));

describeIntegration('the runs of a connection', () => {
  beforeEach(async () => {
    await truncateAll();
    await seedWorkspaceCollection(WORKSPACE, COLLECTION);
  });
  afterAll(closePool);

  async function connect(connector: Connector, more: Partial<ConnectorSyncDeps> = {}) {
    const pool = await getPool();
    const connectionsRepo = createPostgresConnectionsRepository(pool);
    const deps: ConnectorSyncDeps = {
      connectionsRepo,
      items: createPostgresConnectionItems(pool, WORKSPACE),
      documentsRepo: createPostgresDocumentsRepository(pool),
      vault: undefined,
      tokenService: () => undefined,
      connectorFactory: () => connector,
      ...more,
    };
    const { id } = await connectionsRepo.create(WORKSPACE, {
      collection_id: COLLECTION, provider_id: 'zendesk', encrypted_credentials: '{}', credentials_iv: '', credentials_tag: '',
    });
    const documents = async (): Promise<string[]> =>
      (await pool.query<{ external_id: string }>('SELECT external_id FROM documents ORDER BY external_id')).rows.map((row) => row.external_id);
    return { pool, connectionsRepo, id, documents, sync: (onlyFailed = false, now: Partial<ConnectorSyncDeps> = {}) => syncConnection({ ...deps, ...now }, WORKSPACE, id, { onlyFailed }) };
  }

  it('brings 40 of 42, says which 2 failed and why, and reads only those 2 again', async () => {
    const { state, connector } = fakeSource(articles(42));
    state.broken.set('a07', 403).set('a30', 500);
    const { id, sync, documents } = await connect(connector);

    expect(await sync()).toMatchObject({ ingested: 40, failed: 2, status: 'active' });
    expect(await documents()).toHaveLength(40);
    const call = await createWorkspaceClient(WORKSPACE);
    const { body } = await call('GET', `/v1/connectors/${id}`);
    expect(body).toMatchObject({ status: 'active', failure: null, item_count: 42, failed_item_count: 2 });
    expect(body.last_synced_at).not.toBeNull();
    const failed = await call('GET', `/v1/connectors/${id}/failed-items`);
    expect(failed.body.items).toMatchObject([
      { external_id: 'a07', name: 'Article a07', failure: { step: 'read', code: 'access_refused' } },
      { external_id: 'a30', failure: { step: 'read', code: 'source_unavailable' } },
    ]);
    expect(JSON.stringify(failed.body)).not.toContain('do-not-show');

    state.fetched = [];
    state.broken.clear();
    expect(await sync(true)).toMatchObject({ ingested: 2, failed: 0 });
    expect(state.fetched).toEqual(['a07', 'a30']);
    expect((await call('GET', `/v1/connectors/${id}`)).body).toMatchObject({ item_count: 42, failed_item_count: 0 });
  });

  it('gives the failed items in pages', async () => {
    const { state, connector } = fakeSource(articles(9));
    for (const id of ['a01', 'a03', 'a05', 'a07', 'a09']) state.broken.set(id, 403);
    const { id, sync } = await connect(connector);
    await sync();
    const call = await createWorkspaceClient(WORKSPACE);
    const first = await call('GET', `/v1/connectors/${id}/failed-items?limit=3`);
    expect(first.body).toMatchObject({ items: [{ external_id: 'a01' }, { external_id: 'a03' }, { external_id: 'a05' }], next_cursor: 'a05' });
    const second = await call('GET', `/v1/connectors/${id}/failed-items?limit=3&cursor=a05`);
    expect(second.body).toMatchObject({ items: [{ external_id: 'a07' }, { external_id: 'a09' }], next_cursor: null });
  });

  it('reads only what changed', async () => {
    const { state, connector } = fakeSource(articles(5));
    const { sync } = await connect(connector);
    await sync();
    state.fetched = [];
    state.items['a03'] = 'a new text';
    expect(await sync()).toMatchObject({ ingested: 1, bumped: 1 });
    expect(state.fetched).toEqual(['a03']);
  });

  it('gives a document from before the fields of its source without reading or indexing it again', async () => {
    const { state, connector } = fakeSource(articles(2));
    const { queue, sent } = createRecordingQueue();
    const { pool, sync } = await connect(connector, { queue });
    await sync();
    // Fields that somebody added by hand, and one that only the text of the item tells.
    await pool.query(`UPDATE documents SET metadata = metadata || '{"team":"ops","source_author":"Ana"}'`);
    sent.length = 0;
    state.fetched = [];

    state.origin = { url: 'https://acme.example/a', path: 'Guides', createdAt: '2026-12-29T14:00:00Z', state: 'draft' };
    const epoch = async (): Promise<number> =>
      (await pool.query<{ cache_epoch: number }>('SELECT cache_epoch FROM collections WHERE id = $1', [COLLECTION])).rows[0]!.cache_epoch;
    const before = await epoch();
    expect(await sync()).toMatchObject({ ingested: 0, bumped: 0 });
    const { rows } = await pool.query<{ metadata: object; version: number }>('SELECT metadata, version FROM documents');
    expect(rows).toHaveLength(2);
    for (const { metadata, version } of rows) {
      expect(metadata).toMatchObject({
        team: 'ops', connector: 'zendesk', source_author: 'Ana', source_url: 'https://acme.example/a', source_path: 'Guides',
        source_created_at: '2026-12-29T14:00:00.000Z', source_state: 'draft',
      });
      expect(version).toBe(1);
    }
    expect([sent, state.fetched]).toEqual([[], []]);
    // The cached answers of the collection go once, and not again when nothing changed.
    const after = await epoch();
    expect(after).toBeGreaterThan(before);
    await sync();
    expect(await epoch()).toBe(after);
  });

  it('removes the names of the authors when the installation stops keeping them', async () => {
    const { state, connector } = fakeSource(articles(1));
    state.origin = { author: 'Ana', path: 'Guides' };
    const named = await connect(connector);
    await named.sync();
    const metadata = async (): Promise<object> => (await named.pool.query<{ metadata: object }>('SELECT metadata FROM documents')).rows[0]!.metadata;
    expect(await metadata()).toMatchObject({ source_author: 'Ana', source_path: 'Guides' });

    await named.sync(false, { authors: false });
    expect(await metadata()).not.toHaveProperty('source_author');
    expect(await metadata()).toMatchObject({ source_path: 'Guides' });
  });

  it('removes what is gone from the source', async () => {
    const { state, connector } = fakeSource(articles(5));
    const { sync, documents } = await connect(connector);
    await sync();
    delete state.items['a02'];
    expect(await sync()).toMatchObject({ deleted: 1, failed: 0 });
    expect(await documents()).toEqual(['a01', 'a03', 'a04', 'a05']);
  });

  it('removes nothing when the listing fails, is not complete, or the source does not answer', async () => {
    const { state, connector } = fakeSource(articles(4));
    const { id, connectionsRepo, sync, documents } = await connect(connector);
    await sync();
    const synced = (await connectionsRepo.get(WORKSPACE, id))?.last_synced_at;

    state.listing = 401;
    await expect(sync()).rejects.toThrow('401');
    const refused = await connectionsRepo.get(WORKSPACE, id);
    expect(refused).toMatchObject({ status: 'error', failure: { code: 'access_refused' }, last_synced_at: synced, item_count: 4 });
    expect(refused?.failure?.message).not.toContain('do-not-show');

    state.listing = 0;
    state.items = {};
    state.isComplete = false;
    await sync();
    expect(await documents()).toHaveLength(4);

    state.isComplete = true;
    for (const item of ['a01', 'a02', 'a03', 'a04']) state.broken.set(item, 503);
    await sync();
    await sync();
    expect(await documents()).toHaveLength(4);
  });

  it('waits for a second listing when the source still gives an item that it did not list', async () => {
    const { state, connector } = fakeSource(articles(3));
    const { sync, documents } = await connect(connector);
    await sync();
    state.hidden.add('a02');
    expect(await sync()).toMatchObject({ deleted: 0 });
    expect(await documents()).toHaveLength(3);
    expect(await sync()).toMatchObject({ deleted: 1 });
    expect(await documents()).toEqual(['a01', 'a03']);
  });

  it('keeps a document that another connection of the same collection also has', async () => {
    const one = fakeSource(articles(2));
    const other = fakeSource(articles(2));
    const first = await connect(one.connector);
    const second = await connect(other.connector);
    await first.sync();
    await second.sync();
    delete one.state.items['a01'];
    expect(await first.sync()).toMatchObject({ deleted: 0 });
    expect(await first.documents()).toEqual(['a01', 'a02']);
    delete other.state.items['a01'];
    expect(await second.sync()).toMatchObject({ deleted: 1 });
  });

  it('stops after 5 items in a row that the source does not give, and does not lose the others', async () => {
    const { state, connector } = fakeSource(articles(20));
    for (const item of Object.keys(state.items).slice(3)) state.broken.set(item, 503);
    const { id, connectionsRepo, sync } = await connect(connector);
    await expect(sync()).rejects.toThrow('503');
    expect(state.fetched).toHaveLength(8);
    expect(await connectionsRepo.get(WORKSPACE, id)).toMatchObject({ status: 'error', failure: { code: 'source_unavailable' }, last_synced_at: null });
    state.broken.clear();
    expect(await sync()).toMatchObject({ ingested: 17, failed: 0 });
  });

  it.each([
    ['the connection broke', new Error('Connection terminated due to connection timeout')],
    ['the server stops', Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' })],
  ])('does not say that the source failed when it was the database: %s', async (_, cause) => {
    const { connector } = fakeSource(articles(2));
    const { pool, id, connectionsRepo, sync } = await connect(connector);
    const lost = Object.assign(new Error('Failed query', { cause }), { query: 'select 1' });
    const items = { ...createPostgresConnectionItems(pool, WORKSPACE), isUnchanged: () => Promise.reject(lost) };
    await expect(sync(false, { items })).rejects.toThrow('Failed query');
    expect(await connectionsRepo.get(WORKSPACE, id)).toMatchObject({ status: 'error', failure: { code: 'internal_error' } });
    expect(await sync()).toMatchObject({ ingested: 2, failed: 0 });
  });

  it('gives the connection to one run at a time, and to another when the first one died', async () => {
    const { connector } = fakeSource(articles(1));
    const { pool, id, connectionsRepo } = await connect(connector);
    const claims = await Promise.all(Array.from({ length: 8 }, () => connectionsRepo.claimForSync(WORKSPACE, id)));
    const dead = claims.find((run) => run !== null)!;
    expect(claims.filter((run) => run !== null)).toHaveLength(1);
    expect(await connectionsRepo.delete(WORKSPACE, id)).toBe(false);

    await pool.query("UPDATE connections SET sync_lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    const next = await connectionsRepo.claimForSync(WORKSPACE, id);
    expect(next).not.toBeNull();
    // The dead run comes back, and can no longer write.
    expect(await connectionsRepo.renewSync(WORKSPACE, id, dead)).toBe(false);
    await connectionsRepo.finishSync(WORKSPACE, id, dead, { status: 'error', failure: null, item_count: 9, failed_item_count: 9, unknown_reader_count: 0 });
    expect(await connectionsRepo.get(WORKSPACE, id)).toMatchObject({ status: 'syncing', sync_run_id: next, item_count: 0 });
  });

  it('sends the runs whose time has come, once, and also the one whose run died', async () => {
    const { pool, id, connectionsRepo } = await connect(fakeSource({}).connector);
    const later = await connect(fakeSource({}).connector);
    const revoked = await connect(fakeSource({}).connector);
    await pool.query("UPDATE connections SET next_sync_at = now() + interval '10 minutes' WHERE id = $1", [later.id]);
    await connectionsRepo.updateStatus(WORKSPACE, revoked.id, 'revoked');
    const sent: unknown[] = [];
    const queue = { send: (...args: unknown[]) => (sent.push(args[1]), Promise.resolve('job')) } as unknown as Parameters<typeof sendDueSyncs>[1];

    expect(await sendDueSyncs(pool, queue)).toBe(1);
    expect(sent).toEqual([{ connection_id: id, workspace_id: WORKSPACE }]);
    expect(await sendDueSyncs(pool, queue)).toBe(0);

    await connectionsRepo.claimForSync(WORKSPACE, id);
    await pool.query("UPDATE connections SET next_sync_at = now() WHERE id = $1", [id]);
    expect(await sendDueSyncs(pool, queue)).toBe(0);
    await pool.query("UPDATE connections SET sync_lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    expect(await sendDueSyncs(pool, queue)).toBe(1);
  });
});
