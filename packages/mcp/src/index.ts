#!/usr/bin/env node
/**
 * `looprag-mcp` entrypoint (plan T4.1).
 *
 * The standalone bin serves `stdio` — a single-user local agent, authenticated to
 * the REST API with the user's own `LOOPKNOWLEDGE_API_KEY`. The streamable-HTTP transport
 * is an OAuth 2.1 resource server and runs inside the looprag server image
 * (`packages/api/src/mcp.ts`); this bin refuses it (see `standaloneBinRefusal`).
 *
 * EC-1: on stdio, stdout is the JSON-RPC channel — this process MUST NOT write to
 * stdout except via the transport. All diagnostics go to stderr (console.error).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { parseArgs, standaloneBinRefusal } from './cli.js';
import { buildSdkClient } from './sdk-client.js';
import { createServer } from './server.js';

/* eslint-disable no-console -- stderr is the operator channel; stdout is the JSON-RPC stream */

async function main(): Promise<void> {
  const cfg = parseArgs(process.argv.slice(2));
  const refusal = standaloneBinRefusal(cfg);
  if (refusal !== undefined) {
    throw new Error(refusal);
  }

  const client = buildSdkClient(); // reads LOOPKNOWLEDGE_API_URL / LOOPKNOWLEDGE_API_KEY (env only)
  const server = createServer(client);
  await server.connect(new StdioServerTransport());
  console.error('[looprag-mcp] connected over stdio');
}

main().catch((err: unknown) => {
  console.error('[looprag-mcp] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
