import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { RagClient } from 'looprag';
import { createServer } from 'looprag-mcp/server';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

// The MCP tool, the SDK and the route together. Each has its own tests with a double in place of the
// next one, and those passed while the route refused what the tool sent (#95, #383).
describe('MCP create_collection against the real route', () => {
  it('creates a collection with its description', async () => {
    const app = createApp();
    const rag = new RagClient({
      apiKey: 'unused',
      baseURL: 'http://looprag.test',
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
    });
    const [toServer, toClient] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0' });
    await Promise.all([createServer(rag).connect(toClient), client.connect(toServer)]);

    const result = await client.callTool({ name: 'create_collection', arguments: { name: 'docs', description: 'How we work' } });

    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const listed = (await (await app.request('/v1/collections')).json()) as { items: unknown[] };
    expect(listed.items).toEqual([expect.objectContaining({ name: 'docs', description: 'How we work' })]);
    await client.close();
  });
});
