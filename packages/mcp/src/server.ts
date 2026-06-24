import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RagClient } from 'looprag-sdk';

import { registerTools } from './tools.js';

/** Server name + version reported to the MCP host. */
export const SERVER_NAME = 'looprag-mcp';
export const SERVER_VERSION = '0.0.0-rc.0';

/**
 * Build an MCP server with the LoopScaleRag tools registered against the injected
 * SDK client (plan T4.1, ADR D2 — DIP). Pure construction; no transport, no env
 * — the caller owns connection (so tests can drive it over an in-memory pair).
 */
export function createServer(client: RagClient): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerTools(server, client);
  return server;
}
