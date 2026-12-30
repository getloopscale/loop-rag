/**
 * The types of the SDK against what the API sends (#352, #353). A `Record` of every key of a type does not
 * compile when the type changes, and the test fails when the API does not send one of them.
 */
import { createApp } from 'looprag-api/app';
import type { Collection } from 'looprag-contract/collection';
import type { Document } from 'looprag-contract/document';
import { describe, expect, it } from 'vitest';

import { DEFAULT_BASE_URL, RagClient, type FetchLike } from '../../src/index.js';
import { ROUTES } from '../../src/routes.js';

type Keys<T> = Record<keyof T, true>;

const DOCUMENT: Keys<Document> = {
  id: true, workspace_id: true, collection_id: true, status: true, name: true, source_type: true, source_uri: true,
  sha256_hash: true, idempotency_key: true, external_id: true, version: true, metadata: true, failure: true,
  owner_id: true, verification: true,
  created_at: true, updated_at: true,
};
const COLLECTION: Keys<Collection> = {
  id: true, workspace_id: true, name: true, description: true, metadata: true, created_at: true,
};

const queue = {
  send: () => Promise.resolve('job_1'),
  cancel: () => Promise.resolve(),
  getDb: () => ({ executeSql: () => Promise.resolve({ rows: [] }) }),
};

function connect(): RagClient {
  const app = createApp({ queue: queue as never, rateLimitRpm: 10_000 });
  const fetch: FetchLike = async (url, init) => app.request(url, init);
  return new RagClient({ apiKey: 'k', baseURL: 'http://looprag', fetch });
}

describe('the types of the SDK', () => {
  it('have only fields that the API sends', async () => {
    const client = connect();
    const collection = await client.collections.create({ name: 'docs' });
    await client.documents.createRaw({ collection_id: collection.id, name: 'a', content: 'x' } as never);
    const [document] = (await client.documents.list({ limit: 1 })).items;
    // JSON leaves out a field that is undefined, which is how `failure` arrives from the store in memory.
    const { failure: _failure, ...always } = DOCUMENT;
    expect(Object.keys(document ?? {})).toEqual(expect.arrayContaining(Object.keys(always)));
    expect(Object.keys(collection)).toEqual(expect.arrayContaining(Object.keys(COLLECTION)));
  });
});

describe('a list', () => {
  it('goes to the end over every page, for documents and for collections', async () => {
    const client = connect();
    for (let n = 0; n < 250; n++) await client.collections.create({ name: `c${n}` });
    const collections = await (await client.collections.list()).toArray();
    expect(new Set(collections.map((item) => item.id)).size).toBe(250);

    const [first] = collections;
    for (let n = 0; n < 250; n++) {
      await client.documents.createRaw({ collection_id: first!.id, name: `d${n}`, content: `text ${n}` } as never);
    }
    const documents = await (await client.documents.list()).toArray();
    expect(new Set(documents.map((item) => item.id)).size).toBe(250);
  });
});

describe('the address of a request', () => {
  /** What the edge of the platform does: `/v1/rag/x` is `/v1/x` of LoopRag, and nothing else reaches it. */
  const behindTheEdge = (path: string): string | null => (path.startsWith('/v1/rag/') ? `/v1/${path.slice('/v1/rag/'.length)}` : null);
  const pathOf = (client: RagClient, path: string): string => new URL(client.buildRequest('GET', path).url).pathname;

  it('reaches every route through the platform, with only an API key', () => {
    const client = new RagClient({ apiKey: 'k' });
    expect(client.baseURL).toBe(DEFAULT_BASE_URL);
    for (const { path } of ROUTES) {
      const plain = path.replace(/[{}]/g, '');
      expect(behindTheEdge(pathOf(client, plain))).toBe(plain);
    }
  });

  it.each(['http://localhost:8787', 'http://localhost:8787/', 'https://v1.example.com'])('goes straight to a LoopRag at %s', (baseURL) => {
    expect(pathOf(new RagClient({ apiKey: 'k', baseURL }), '/v1/collections')).toBe('/v1/collections');
  });
});
