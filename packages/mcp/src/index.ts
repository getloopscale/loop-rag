#!/usr/bin/env node
/**
 * `@usetheo/rag-mcp` entrypoint (plan T4.1 / M16 T3.1).
 *
 * Two transports (ADR D2/D3): `stdio` (default — single-user local agent) and
 * `streamable-http` (the Theo MCP Gateway Model B deployment — per-session key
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
    const client = buildSdkClient(); // reads THEORAG_API_URL / THEORAG_API_KEY (env only)
    const server = createServer(client);
    await server.connect(new StdioServerTransport());
    console.error('[theo-rag-mcp] connected over stdio');
    return;
  }

  // streamable-http: the gateway injects a per-tenant minted key per request; the
  // listener binds one RagClient per MCP session from that bearer (tenant isolation).
  // THEORAG_API_URL is the theo-rag REST base the per-session clients call.
  const handle = await connectStreamableHttp({
    host: cfg.host,
    port: cfg.port,
    ...(process.env['THEORAG_API_URL'] !== undefined ? { baseURL: process.env['THEORAG_API_URL'] } : {}),
    ...(cfg.tls !== undefined ? { tls: cfg.tls } : {}),
  });
  console.error(
    `[theo-rag-mcp] listening on ${cfg.tls !== undefined ? 'https' : 'http'}://${handle.host}:${handle.port}/ (streamable-http)`,
  );
}

main().catch((err: unknown) => {
  console.error('[theo-rag-mcp] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
