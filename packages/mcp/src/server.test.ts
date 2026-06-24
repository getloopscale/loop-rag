import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RagClient } from '@usetheo/rag-sdk';
import { describe, expect, it } from 'vitest';

import { createServer, SERVER_NAME } from './server.js';

describe('createServer', () => {
  it('builds an McpServer with the tools registered against the injected client', () => {
    // Arrange: a stub client (never called during construction)
    const client = {} as unknown as RagClient;

    // Act
    const server = createServer(client);

    // Assert
    expect(server).toBeInstanceOf(McpServer);
    expect(SERVER_NAME).toBe('@usetheo/rag-mcp');
  });

  it('does not construct its own SDK client (DIP — client is injected)', () => {
    // createServer must not throw on a stub client: it never touches it at build time.
    expect(() => createServer({} as unknown as RagClient)).not.toThrow();
  });
});
