#!/usr/bin/env node
/**
 * `looprag-mcp` entrypoint (plan T4.1 / M16 T3.1).
 *
 * Two transports (ADR D2/D3): `stdio` (default — single-user local agent) and
 * `streamable-http` (the LoopScale MCP Gateway Model B deployment — per-session key
 * binding, dev-TLS). Selected via `--transport`.
 *
 * EC-1: on stdio, stdout is the JSON-RPC channel — this process MUST NOT write to
 * stdout except via the transport. All diagnostics go to stderr (console.error).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { parseArgs } from './cli.js';
import { buildSdkClient } from './sdk-client.js';
import { createServer } from './server.js';
import { connectStreamableHttp } from './transports/streamable-http.js';

/* eslint-disable no-console -- stderr is the operator channel; stdout is the JSON-RPC stream */

async function main(): Promise<void> {
  const cfg = parseArgs(process.argv.slice(2));

  if (cfg.transport === 'stdio') {
    const client = buildSdkClient(); // reads LOOPKNOWLEDGE_API_URL / LOOPKNOWLEDGE_API_KEY (env only)
    const server = createServer(client);
    await server.connect(new StdioServerTransport());
    console.error('[looprag-mcp] connected over stdio');
    return;
  }

  // streamable-http: the gateway injects a per-tenant minted key per request; the
  // listener binds one RagClient per MCP session from that bearer (tenant isolation).
  // LOOPKNOWLEDGE_API_URL is the looprag REST base the per-session clients call.
  const handle = await connectStreamableHttp({
    host: cfg.host,
    port: cfg.port,
    ...(process.env['LOOPKNOWLEDGE_API_URL'] !== undefined ? { baseURL: process.env['LOOPKNOWLEDGE_API_URL'] } : {}),
    ...(cfg.tls !== undefined ? { tls: cfg.tls } : {}),
  });
  console.error(
    `[looprag-mcp] listening on ${cfg.tls !== undefined ? 'https' : 'http'}://${handle.host}:${handle.port}/ (streamable-http)`,
  );
}

main().catch((err: unknown) => {
  console.error('[looprag-mcp] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
