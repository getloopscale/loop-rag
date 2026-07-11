import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { RagClient } from '@usetheo/rag-sdk';
import { afterEach, describe, expect, it } from 'vitest';

import { assertNonLocalhostHasTls, bearerFrom, connectStreamableHttp, type StreamableHttpHandle } from './streamable-http.js';

/** A stub RagClient — tools/list never invokes it, so an empty object suffices. */
const stubClient = {} as unknown as RagClient;

let handle: StreamableHttpHandle | undefined;
afterEach(async () => {
  if (handle !== undefined) {
    await handle.close();
    handle = undefined;
  }
});

async function connectMcpClient(url: string, apiKey: string): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  });
  // SDK client transport onclose typing friction under exactOptionalPropertyTypes.
  await client.connect(transport as unknown as Parameters<typeof client.connect>[0]);
  return client;
}

describe('assertNonLocalhostHasTls', () => {
  it('accepts localhost without TLS', () => {
    expect(() => assertNonLocalhostHasTls('127.0.0.1', false)).not.toThrow();
    expect(() => assertNonLocalhostHasTls('localhost', false)).not.toThrow();
  });
  it('refuses a non-localhost host without TLS (fail-fast)', () => {
    expect(() => assertNonLocalhostHasTls('0.0.0.0', false)).toThrow(/without TLS/);
  });
  it('accepts a non-localhost host WITH TLS', () => {
    expect(() => assertNonLocalhostHasTls('0.0.0.0', true)).not.toThrow();
  });
});

describe('bearerFrom', () => {
  it('extracts the token', () => {
    expect(bearerFrom('Bearer rag_live_abc')).toBe('rag_live_abc');
  });
  it('is undefined when absent or malformed', () => {
    expect(bearerFrom(undefined)).toBeUndefined();
    expect(bearerFrom('rag_live_abc')).toBeUndefined();
    expect(bearerFrom('Bearer ')).toBeUndefined();
  });
});

describe('connectStreamableHttp over HTTP (localhost)', () => {
  it('serves an MCP session and exposes the 9 rag tools; the per-session client is built from the bearer', async () => {
    const seenKeys: string[] = [];
    handle = await connectStreamableHttp({
      host: '127.0.0.1',
      port: 0,
      buildClient: (apiKey: string): RagClient => {
        seenKeys.push(apiKey);
        return stubClient;
      },
    });

    const client = await connectMcpClient(`http://127.0.0.1:${handle.port}/`, 'rag_live_tenant1');
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();

    expect(names).toEqual([
      'ask',
      'connect_source',
      'create_collection',
      'get_analytics',
      'ingest_document',
      'list_collections',
      'list_sources',
      'retrieve',
      'sync_source',
    ]);
    // the session's RagClient was built from THIS request's minted bearer (tenant isolation).
    expect(seenKeys).toContain('rag_live_tenant1');
    await client.close();
  });

  it('binds a DISTINCT client per session (two tenants → two keys)', async () => {
    const seenKeys: string[] = [];
    handle = await connectStreamableHttp({
      host: '127.0.0.1',
      port: 0,
      buildClient: (apiKey: string): RagClient => {
        seenKeys.push(apiKey);
        return stubClient;
      },
    });
    const c1 = await connectMcpClient(`http://127.0.0.1:${handle.port}/`, 'rag_live_A');
    const c2 = await connectMcpClient(`http://127.0.0.1:${handle.port}/`, 'rag_live_B');
    await c1.listTools();
    await c2.listTools();
    expect(seenKeys).toContain('rag_live_A');
    expect(seenKeys).toContain('rag_live_B');
    await c1.close();
    await c2.close();
  });

  it('rejects an oversized pre-auth body with 413 (CWE-400 guard)', async () => {
    handle = await connectStreamableHttp({ host: '127.0.0.1', port: 0, buildClient: () => stubClient });
    const huge = 'x'.repeat(300 * 1024); // > MAX_BODY_BYTES (256 KiB)
    const res = await fetch(`http://127.0.0.1:${handle.port}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { junk: huge } }),
    });
    expect(res.status).toBe(413);
  });

  it('rejects an initialize with no bearer (401 fail-closed)', async () => {
    handle = await connectStreamableHttp({ host: '127.0.0.1', port: 0, buildClient: () => stubClient });
    const res = await fetch(`http://127.0.0.1:${handle.port}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } } }),
    });
    expect(res.status).toBe(401);
  });
});

describe('connectStreamableHttp over HTTPS (dev-TLS)', () => {
  it('boots an HTTPS listener with a self-signed cert and serves the tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-mcp-tls-'));
    try {
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
        '-days', '1', '-subj', '/CN=localhost',
      ]);
      const cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
      const key = readFileSync(join(dir, 'key.pem'), 'utf8');
      handle = await connectStreamableHttp({ host: '127.0.0.1', port: 0, tls: { cert, key }, buildClient: () => stubClient });

      // allow the self-signed cert for this test process only.
      const prev = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
      process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
      try {
        const client = await connectMcpClient(`https://127.0.0.1:${handle.port}/`, 'rag_live_tls');
        const tools = await client.listTools();
        expect(tools.tools.map((t) => t.name)).toContain('ask');
        await client.close();
      } finally {
        if (prev === undefined) delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
        else process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = prev;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
