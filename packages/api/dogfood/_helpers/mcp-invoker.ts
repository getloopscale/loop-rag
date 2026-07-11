/**
 * ROADMAP-dogfood DF0 (T1.1) — in-process MCP protocol invoker for dogfood scenarios.
 *
 * Builds a REAL MCP round-trip: `createServer(sdk)` (the `@usetheo/rag-mcp` server with
 * its 5 tools) linked to an MCP `Client` via `InMemoryTransport`. `callTool` performs a
 * genuine JSON-RPC call → tool handler → the injected `RagClient` → real HTTP → real DB.
 * No subprocess (ADR D1) — keeps the runner's bounded-teardown + always-exit-0 invariant.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '@usetheo/rag-mcp/server';
import type { RagClient } from '@usetheo/rag-sdk';

export interface McpInvoker {
  /** Perform a real MCP tool call over the in-memory transport. */
  callTool(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  /** Close the client transport (idempotent-safe within the runner teardown). */
  dispose(): Promise<void>;
}

/** Wire an MCP client↔server pair over the given SDK client and return the invoker. */
export async function createMcpInvoker(sdk: RagClient): Promise<McpInvoker> {
  const server = createServer(sdk);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'dogfood-mcp-invoker', version: '0.0.0' });
  await client.connect(clientTransport);

  return {
    async callTool(name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
      return (await client.callTool({ name, arguments: args })) as CallToolResult;
    },
    async dispose(): Promise<void> {
      await client.close();
    },
  };
}
