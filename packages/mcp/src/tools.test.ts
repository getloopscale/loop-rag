import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RagAPIError, type RagClient } from 'looprag';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { registerTools, TOOL_NAMES } from './tools.js';

type ToolCb = (args: Record<string, unknown>) => Promise<{
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}>;

/**
 * Fake MCP server — records registerTool(name, config, cb) AND validates args the way
 * the real server does.
 *
 * v9-M2 review round: the previous version DISCARDED the config (`_config: unknown`),
 * so every tool callback ran unvalidated. That made `ask passes strategy through` pass
 * while asserting `strategy: 'graph'` — a value the shipped schema rejects. A double that
 * silently drops the contract half of the unit under test does not test the unit; it is
 * why the milestone's only strategy pass-through coverage was actively wrong.
 *
 * The real path is `McpServer.validateToolInput` (mcp.js:166-181): it normalizes the raw
 * shape to `z.object(...)`, `safeParseAsync`es the arguments, and on failure throws
 * `McpError(InvalidParams, 'Input validation error: Invalid arguments for tool <n>: <msg>')`
 * — so zod's issue message is exactly what an MCP client reads. This double mirrors that,
 * returning the message as an `isError` tool result so a test can assert the TEXT.
 */
function makeFakeServer(): { server: McpServer; tools: Map<string, ToolCb> } {
  const tools = new Map<string, ToolCb>();
  const server = {
    registerTool(name: string, config: { inputSchema?: z.ZodRawShape }, cb: ToolCb): void {
      const shape = config?.inputSchema;
      tools.set(name, async (args) => {
        if (shape !== undefined) {
          const parsed = z.object(shape).safeParse(args);
          if (!parsed.success) {
            const msg = parsed.error.issues.map((i) => i.message).join('; ');
            return {
              content: [
                { type: 'text' as const, text: `Input validation error: Invalid arguments for tool ${name}: ${msg}` },
              ],
              isError: true,
            };
          }
        }
        return cb(args);
      });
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

  it('says the error code of the API, and never what the server wrote beside it (#384)', async () => {
    const { server, tools } = makeFakeServer();
    const refused = (code: string) => () =>
      Promise.reject(new RagAPIError(422, { error: code, message: 'token sk-secret was refused' }, undefined));
    const { client } = makeFakeClient({
      retrievals: { create: refused('collection_not_found') },
      connectors: { connect: refused('token sk-secret was refused') },
    });
    registerTools(server, client);

    const known = await tools.get('retrieve')!({ collection_id: 'col_x', query: 'q' });
    expect(known).toMatchObject({ isError: true, content: [{ text: 'retrieve failed: API returned HTTP 422 (collection_not_found).' }] });
    const odd = await tools.get('connect_source')!({ provider: 'notion', collection_id: 'col_1', token: 'sk-secret' });
    expect(odd).toMatchObject({ isError: true, content: [{ text: 'connect_source failed: API returned HTTP 422.' }] });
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

  // v9-M2 review round: this test asserted pass-through of `strategy: 'graph'` and
  // PASSED, because the old fake discarded the zod config. 'graph' has been rejected since
  // T1.1. Re-pointed at a surviving strategy, which is the behavior it meant to cover.
  it('ask passes strategy through to answers.create (M23)', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    await tools.get('ask')!({
      collection_id: 'col_1',
      question: 'who invented the analytical engine?',
      strategy: 'hybrid',
    });
    expect((calls['answers.create'] as unknown[])[0]).toMatchObject({
      collection_id: 'col_1',
      question: 'who invented the analytical engine?',
      strategy: 'hybrid',
    });
  });

  it('ask takes several collections, or none, and the turns before the question', async () => {
    const { server, tools } = makeFakeServer();
    const { client, calls } = makeFakeClient();
    registerTools(server, client);
    const scope = { collection_ids: ['col_1', 'col_2'], previous_turns: [{ question: 'How long is a vacation?', answer: '30 days.' }] };
    await tools.get('ask')!({ question: 'and when I am sick?', ...scope });
    expect(calls['answers.create']).toEqual([{ question: 'and when I am sick?', ...scope }]);
    await tools.get('ask')!({ question: 'capital?' });
    expect(calls['answers.create']).toEqual([{ question: 'capital?' }]);
  });

  // EC-11 (plan :587). The HTTP surface answers a removed strategy with a message naming
  // the removal, the version, the ADR and the replacement; MCP answered with zod's generic
  // "Invalid enum value. Expected 'vector' | 'keyword' | 'hybrid', received 'graph'".
  // The `.describe()` on the field is SCHEMA DOCUMENTATION and never reaches the error
  // path — verified by executing the shipped schema. Fail-closed held; the affordance did not.
  it('mcp_retrieve_tool_surfaces_a_message_naming_the_removal', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('retrieve')!({
      collection_id: 'col_1',
      query: 'who invented the analytical engine?',
      strategy: 'graph',
    });
    expect(res.isError).toBe(true);
    const text = res.content[0]!.text;
    expect(text).toContain('graph');
    expect(text).toContain('global');
    expect(text).toContain('v9-M2');
    expect(text).toContain('ADR 0009');
    expect(text).toContain('hybrid');
    // Never the bare zod default.
    expect(text).not.toContain('Invalid enum value');
  });

  it('mcp_ask_tool_surfaces_a_message_naming_the_removal', async () => {
    const { server, tools } = makeFakeServer();
    const { client } = makeFakeClient();
    registerTools(server, client);
    const res = await tools.get('ask')!({
      collection_id: 'col_1',
      question: 'q?',
      strategy: 'global',
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('removed in v9-M2');
  });

  it('mcp_strategy_message_is_byte_identical_to_the_core_contract_message', async () => {
    // Drift guard. looprag-mcp does NOT depend on looprag (only on the SDK),
    // and the SDK deliberately emits no core specifier into its build — so the message is
    // hand-duplicated here, exactly like the strategy literal already is across the four
    // contract surfaces. This pins the copy to the original by reading core's source.
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const { dirname, resolve } = await import('node:path');
    const here = dirname(fileURLToPath(import.meta.url));
    const coreSrc = readFileSync(
      resolve(here, '../../contract/src/retrieval/strategy.ts'),
      'utf8',
    );
    const m = coreSrc.match(/export const REMOVED_STRATEGY_MESSAGE\s*=\s*\n?\s*("[^"]+"|'[^']+');/);
    expect(m, 'core REMOVED_STRATEGY_MESSAGE not found — the drift guard would pass vacuously').toBeTruthy();
    const canonical = m![1]!.slice(1, -1);
    const { REMOVED_STRATEGY_MESSAGE } = await import('./tools.js');
    expect(REMOVED_STRATEGY_MESSAGE).toBe(canonical);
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
