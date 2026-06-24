import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { RagClient } from '@usetheo/rag-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createServer } from '../../src/server.js';
import { TOOL_NAMES } from '../../src/tools.js';

/**
 * End-to-end seam (plan T5.1): drive the real McpServer through an in-memory
 * client↔server transport pair (no process, no network). Proves registration +
 * transport wiring + SDK delegation are correct together.
 */
function fakeRagClient(answersImpl?: () => Promise<unknown>): RagClient {
  return {
    answers: {
      create:
        answersImpl ??
        (() =>
          Promise.resolve({
            answer: 'Paris is the capital of France.',
            citations: [{ document_id: 'doc-1', chunk_id: 'c1' }],
            confidence: 'high',
          })),
    },
  } as unknown as RagClient;
}

async function connectedClient(rag: RagClient): Promise<Client> {
  const server = createServer(rag);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('MCP server e2e (in-memory transport)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('lists exactly the canonical tool set over the transport', async () => {
    const client = await connectedClient(fakeRagClient());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    await client.close();
  });

  it('ask returns a text result with the answer over the transport', async () => {
    const client = await connectedClient(fakeRagClient());
    const res = await client.callTool({
      name: 'ask',
      arguments: { collection_id: 'col_1', question: 'capital of France?' },
    });
    const content = res.content as { type: string; text: string }[];
    expect(content[0]!.type).toBe('text');
    expect(content[0]!.text).toContain('Paris');
    expect(res.isError).toBeFalsy();
    await client.close();
  });

  it('rejects an empty/whitespace question on ask (EC-3) without calling the SDK', async () => {
    let sdkCalled = false;
    const client = await connectedClient(
      fakeRagClient(() => {
        sdkCalled = true;
        return Promise.resolve({ answer: 'x', citations: [] });
      }),
    );
    // whitespace-only is rejected by the trim().min(1) schema at the transport boundary,
    // surfaced as an isError validation result BEFORE the handler/SDK runs.
    const res = await client.callTool({
      name: 'ask',
      arguments: { collection_id: 'col_1', question: '   ' },
    });
    expect(res.isError).toBe(true);
    const content = res.content as { type: string; text: string }[];
    expect(content[0]!.text.toLowerCase()).toContain('validation');
    expect(sdkCalled).toBe(false);
    await client.close();
  });

  it('rejects an empty name on create_collection (EC-3)', async () => {
    const client = await connectedClient(fakeRagClient());
    const res = await client.callTool({ name: 'create_collection', arguments: { name: '' } });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('an SDK failure maps to an isError result without leaking a secret', async () => {
    const sentinel = 'SECRET-zzz';
    const client = await connectedClient(
      fakeRagClient(() => Promise.reject(new Error(`boom ${sentinel}`))),
    );
    const res = await client.callTool({
      name: 'ask',
      arguments: { collection_id: 'col_1', question: 'q' },
    });
    const content = res.content as { type: string; text: string }[];
    expect(res.isError).toBe(true);
    expect(content[0]!.text).not.toContain(sentinel);
    await client.close();
  });
});
