import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RagClient } from '@usetheo/rag-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerTools, TOOL_NAMES } from './tools.js';

type ToolCb = (args: Record<string, unknown>) => Promise<{
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}>;

/** Capturing fake MCP server — records registerTool(name, config, cb). */
function makeFakeServer(): { server: McpServer; tools: Map<string, ToolCb> } {
  const tools = new Map<string, ToolCb>();
  const server = {
    registerTool(name: string, _config: unknown, cb: ToolCb): void {
      tools.set(name, cb);
    },
  } as unknown as McpServer;
  return { server, tools };
}

/** Fake SDK client recording the methods the tools call. */
function makeFakeClient(over: Record<string, unknown> = {}): {
  client: RagClient;
  calls: Record<string, unknown[]>;
} {
  const calls: Record<string, unknown[]> = {};
  const rec =
    (key: string, ret: unknown) =>
    (...args: unknown[]) => {
      calls[key] = args;
      return Promise.resolve(ret);
    };
  const client = {
    collections: {
      create: rec('collections.create', { id: 'col_1', name: 'docs' }),
      list: rec('collections.list', { items: [{ id: 'col_1', name: 'docs' }] }),
    },
    documents: {
      createRaw: rec('documents.createRaw', { id: 'doc_1' }),
      createFromUrl: rec('documents.createFromUrl', { id: 'doc_2' }),
    },
    retrievals: {
      create: rec('retrievals.create', { trace_id: 'tr', results: [] }),
    },
    answers: {
      create: rec('answers.create', {
        answer: 'Paris.',
        citations: [{ document_id: 'doc_1', chunk_id: 'c1' }],
        confidence: 'high',
      }),
    },
    connectors: {
      connect: rec('connectors.connect', { id: 'conn_1', provider_id: 'dropbox', collection_id: 'col_1' }),
      sync: rec('connectors.sync', undefined),
      list: rec('connectors.list', {
        items: [{ id: 'conn_1', provider_id: 'dropbox', collection_id: 'col_1', status: 'active' }],
      }),
    },
    analytics: {
      summary: rec('analytics.summary', {
        window: { since: 't' },
        totals: { retrievals: 5, answers: 3, empty_retrieval_rate: 0 },
        latency: { p50_ms: 1, p95_ms: 2 },
        confidence: { high: 1, medium: 0, low: 0 },
      }),
    },
    ...over,
  } as unknown as RagClient;
  return { client, calls };
}

describe('registerTools', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('registers exactly the canonical tool set', () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    expect([...tools.keys()].sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('create_collection calls collections.create and returns text', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('create_collection')!({ name: 'docs' });
    expect((calls['collections.create'] as unknown[])[0]).toMatchObject({ name: 'docs' });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('col_1');
  });

  it('ingest_document routes content → createRaw and url → createFromUrl', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);

    const raw = await tools.get('ingest_document')!({ collection: 'col_1', content: 'hello' });
    expect((calls['documents.createRaw'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      content: 'hello',
    });
    expect(raw.isError).toBeFalsy();

    const url = await tools.get('ingest_document')!({
      collection: 'col_1',
      url: 'https://example.com/d.txt',
    });
    expect((calls['documents.createFromUrl'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      url: 'https://example.com/d.txt',
    });
    expect(url.isError).toBeFalsy();
  });

  it('ingest_document requires exactly one of content/url (EC-2)', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);

    const neither = await tools.get('ingest_document')!({ collection: 'col_1' });
    expect(neither.isError).toBe(true);
    expect(neither.content[0]!.text).toContain('exactly one');

    const both = await tools.get('ingest_document')!({
      collection: 'col_1',
      content: 'x',
      url: 'https://e.com/d',
    });
    expect(both.isError).toBe(true);

    // No SDK call happened for the invalid inputs.
    expect(calls['documents.createRaw']).toBeUndefined();
    expect(calls['documents.createFromUrl']).toBeUndefined();
  });

  it('create_collection forwards the optional description to the SDK', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    await tools.get('create_collection')!({ name: 'docs', description: 'my docs' });
    expect((calls['collections.create'] as unknown[])[0]).toMatchObject({
      name: 'docs',
      description: 'my docs',
    });
  });

  it('ingest_document forwards the optional name to the SDK payload', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    await tools.get('ingest_document')!({ collection: 'col_1', content: 'hi', name: 'note.txt' });
    expect((calls['documents.createRaw'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      content: 'hi',
      name: 'note.txt',
    });
  });

  it('retrieve passes strategy, top_k and filter through to retrievals.create', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    await tools.get('retrieve')!({
      collection_id: 'col_1',
      query: 'paris',
      strategy: 'hybrid',
      top_k: 5,
      filter: { status: { $ne: 'archived' } },
    });
    expect((calls['retrievals.create'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      query: 'paris',
      strategy: 'hybrid',
      top_k: 5,
      filter: { status: { $ne: 'archived' } },
    });
  });

  it('list_collections renders the empty case as "No collections."', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient({
      collections: {
        create: () => Promise.resolve({ id: 'x', name: 'x' }),
        list: () => Promise.resolve({ items: [] }),
      },
    });
    registerTools(server, client);
    const res = await tools.get('list_collections')!({});
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('No collections');
  });

  it('retrieve formats results', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('retrieve')!({ collection_id: 'col_1', query: 'paris' });
    expect((calls['retrievals.create'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      query: 'paris',
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text.toLowerCase()).toContain('no result');
  });

  it('ask returns answer with citations and confidence', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('ask')!({ collection_id: 'col_1', question: 'capital?' });
    expect(res.isError).toBeFalsy();
    const text = res.content[0]!.text;
    expect(text).toContain('Paris.');
    expect(text).toContain('doc_1');
    expect(text.toLowerCase()).toContain('high');
  });

  it('ask passes strategy through to answers.create (M23)', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    await tools.get('ask')!({
      collection_id: 'col_1',
      question: 'who invented the analytical engine?',
      strategy: 'graph',
    });
    expect((calls['answers.create'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      question: 'who invented the analytical engine?',
      strategy: 'graph',
    });
  });

  it('list_collections returns text', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('list_collections')!({});
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('col_1');
  });

  it('maps an SDK error to isError WITHOUT leaking a secret in the message', async () => {
    const sentinel = 'SECRET-leaked-key-zzz';
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient({
      answers: {
        create: () => Promise.reject(new Error(`request failed echoing ${sentinel}`)),
      },
    });
    registerTools(server, client);
    const res = await tools.get('ask')!({ collection_id: 'col_1', question: 'q' });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).not.toContain(sentinel);
    // the full error WAS logged to stderr (operator channel), not the result
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  // ── M21 T3.1: connector + analytics tools ──

  it('connect_source calls connectors.connect and NEVER echoes the credential', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('connect_source')!({
      provider: 'dropbox',
      collection_id: 'col_1',
      refresh_token: 'SECRET-refresh-token-zzz',
    });
    expect((calls['connectors.connect'] as unknown[])[0]).toMatchObject({
      provider: 'dropbox',
      collection_id: 'col_1',
      refresh_token: 'SECRET-refresh-token-zzz',
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('conn_1');
    // the credential value MUST NOT appear in the tool result
    expect(res.content[0]!.text).not.toContain('SECRET-refresh-token-zzz');
  });

  it('sync_source calls connectors.sync', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('sync_source')!({ connection_id: 'conn_1' });
    expect((calls['connectors.sync'] as unknown[])[0]).toBe('conn_1');
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('conn_1');
  });

  it('list_sources formats the connections', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('list_sources')!({});
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('conn_1');
    expect(res.content[0]!.text).toContain('dropbox');
  });

  it('get_analytics returns the KPI summary', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('get_analytics')!({});
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('Retrievals: 5');
    expect(res.content[0]!.text).toContain('Answers: 3');
  });

  it('connect_source maps an SDK error to isError WITHOUT leaking the credential', async () => {
    const sentinel = 'SECRET-leaked-refresh-zzz';
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient({
      connectors: {
        connect: () => Promise.reject(new Error(`connect failed echoing ${sentinel}`)),
        sync: () => Promise.resolve(),
        list: () => Promise.resolve({ items: [] }),
      },
    });
    registerTools(server, client);
    const res = await tools.get('connect_source')!({ provider: 'dropbox', collection_id: 'col_1', refresh_token: sentinel });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).not.toContain(sentinel);
  });
});
