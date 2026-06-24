#!/usr/bin/env node
/**
 * `looprag-mcp` stdio entrypoint (plan T4.1, ADR D2).
 *
 * EC-1: stdout is the JSON-RPC channel — this process MUST NOT write anything to
 * stdout except via the transport. All diagnostics go to stderr (console.error).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { buildSdkClient } from './sdk-client.js';
import { createServer } from './server.js';

async function main(): Promise<void> {
  const client = buildSdkClient(); // reads LOOPKNOWLEDGE_API_URL / LOOPKNOWLEDGE_API_KEY (env only)
  const server = createServer(client);
  await server.connect(new StdioServerTransport());
  // stderr only — never stdout (EC-1)
  // eslint-disable-next-line no-console -- stderr is the operator channel; stdout is the JSON-RPC stream
  console.error('[looprag-mcp] connected over stdio');
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console -- stderr is the operator channel; stdout is the JSON-RPC stream
  console.error('[looprag-mcp] fatal:', err);
  process.exit(1);
});
