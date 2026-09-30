import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { RagClient } from 'looprag-sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { startOAuthFixture, TEST_RESOURCE, type OAuthFixture } from '../../tests/support/oauth-fixture.js';
import { loadOAuthConfig, type OAuthResourceConfig } from '../auth/oauth-config.js';
import { createTokenVerifier, type TokenIdentity, type TokenVerifier } from '../auth/token-verifier.js';

import { assertTransportSecurity, connectStreamableHttp, type StreamableHttpHandle } from './streamable-http.js';

const METADATA_URL = 'https://app-dev.example.test/.well-known/oauth-protected-resource/mcp/rag';
const INVALID_TOKEN_CHALLENGE = `Bearer error="invalid_token", resource_metadata="${METADATA_URL}"`;

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } },
};
const MCP_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

/** A RagClient whose only behaviour is listing the collections of the tenant it was bound to. */
function tenantClient(tenantId: string): RagClient {
  return {
    collections: {
      list: () => Promise.resolve({ items: [{ id: `col_${tenantId}`, name: `${tenantId}-docs` }] }),
    },
  } as unknown as RagClient;
}

let as: OAuthFixture;
let verifier: TokenVerifier;
let handle: StreamableHttpHandle | undefined;
let bound: TokenIdentity[] = [];
let released: string[] = [];

function config(env: Record<string, string> = {}): OAuthResourceConfig {
  return loadOAuthConfig({ LOOPMCP_RESOURCE: TEST_RESOURCE, LOOPSCALE_OAUTH_ISSUER: as.issuer, LOOPSCALE_OAUTH_JWKS_URI: as.jwksUri, ...env });
}

async function start(
  overrides: { env?: Record<string, string>; host?: string; verifier?: TokenVerifier; tls?: { cert: string; key: string } } = {},
): Promise<StreamableHttpHandle> {
  const oauth = config(overrides.env);
  handle = await connectStreamableHttp({
    host: overrides.host ?? '127.0.0.1',
    port: 0,
    oauth,
    verifier: overrides.verifier ?? verifier,
    bindTenant: (identity) => {
      bound.push(identity);
      return { client: tenantClient(identity.tenantId), release: () => void released.push(identity.tenantId) };
    },
    log: () => undefined,
    ...(overrides.tls !== undefined ? { tls: overrides.tls } : {}),
  });
  return handle;
}

function base(h: StreamableHttpHandle): string {
  return `http://127.0.0.1:${h.port}`;
}

async function connectMcpClient(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport as unknown as Parameters<typeof client.connect>[0]);
  return client;
}

async function initializeWith(h: StreamableHttpHandle, headers: Record<string, string>, path = '/'): Promise<Response> {
  return fetch(`${base(h)}${path}`, { method: 'POST', headers: { ...MCP_HEADERS, ...headers }, body: JSON.stringify(INITIALIZE) });
}

beforeAll(async () => {
  as = await startOAuthFixture();
  verifier = createTokenVerifier({ issuer: as.issuer, resource: TEST_RESOURCE, jwksUri: as.jwksUri });
});

afterAll(async () => {
  await as.close();
});

afterEach(async () => {
  if (handle !== undefined) {
    await handle.close();
    handle = undefined;
  }
  bound = [];
  released = [];
});


describe('assertTransportSecurity', () => {
  it('accepts localhost without TLS', () => {
    expect(() => assertTransportSecurity('127.0.0.1', { tls: false, tlsTerminatedUpstream: false })).not.toThrow();
  });
  it('refuses a non-localhost host without TLS', () => {
    expect(() => assertTransportSecurity('0.0.0.0', { tls: false, tlsTerminatedUpstream: false })).toThrow(/without TLS/);
  });
  it('accepts a non-localhost host with TLS', () => {
    expect(() => assertTransportSecurity('0.0.0.0', { tls: true, tlsTerminatedUpstream: false })).not.toThrow();
  });
  it('accepts plain HTTP off localhost when TLS is terminated upstream', () => {
    expect(() => assertTransportSecurity('0.0.0.0', { tls: false, tlsTerminatedUpstream: true })).not.toThrow();
  });
});

describe('protected resource metadata', () => {
  it('serves the root document without a token', async () => {
    const h = await start({ env: { LOOPMCP_SCOPES_SUPPORTED: 'rag:read' } });
    const res = await fetch(`${base(h)}/.well-known/oauth-protected-resource`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resource: TEST_RESOURCE,
      authorization_servers: [as.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['rag:read'],
    });
  });

  it('serves the path-suffixed document without a token', async () => {
    const h = await start();
    const res = await fetch(`${base(h)}/.well-known/oauth-protected-resource/mcp/rag`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { resource: string }).resource).toBe(TEST_RESOURCE);
  });
});

describe('token enforcement', () => {
  it('answers 401 with the resource_metadata challenge when no Authorization header is sent', async () => {
    const h = await start();
    const res = await initializeWith(h, {});
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(INVALID_TOKEN_CHALLENGE);
    expect(bound).toEqual([]);
  });

  it('ignores a token passed in the query string', async () => {
    const h = await start();
    const token = await as.sign();
    const res = await initializeWith(h, {}, `/?access_token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(401);
    expect(bound).toEqual([]);
  });

  it('answers 401 to a token from another issuer', async () => {
    const h = await start();
    const res = await initializeWith(h, { Authorization: `Bearer ${await as.sign({ iss: 'https://evil.example/' })}` });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(INVALID_TOKEN_CHALLENGE);
  });

  it('answers 401 to an API key, which is no longer a credential here', async () => {
    const h = await start();
    const res = await initializeWith(h, { Authorization: 'Bearer rag_live_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' });
    expect(res.status).toBe(401);
  });

  it('answers 403 insufficient_scope naming the scope when a required scope is missing', async () => {
    const h = await start({ env: { LOOPMCP_REQUIRED_SCOPES: 'rag:read' } });
    const res = await initializeWith(h, { Authorization: `Bearer ${await as.sign({ scope: 'openid' })}` });
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer error="insufficient_scope", scope="rag:read", resource_metadata="${METADATA_URL}"`,
    );
    expect(bound).toEqual([]);
  });

  it('answers 503 and binds nothing when the key set cannot be fetched', async () => {
    const offline = createTokenVerifier({ issuer: as.issuer, resource: TEST_RESOURCE, jwksUri: 'http://127.0.0.1:1/jwks.json' });
    const h = await start({ verifier: offline });
    const res = await initializeWith(h, { Authorization: `Bearer ${await as.sign()}` });
    expect(res.status).toBe(503);
    expect(bound).toEqual([]);
  });

  it('validates the token on every request of a session, not only on initialize', async () => {
    const h = await start();
    const client = await connectMcpClient(`${base(h)}/`, await as.sign());
    const sessionId = (client.transport as unknown as { sessionId?: string }).sessionId ?? '';
    const res = await fetch(`${base(h)}/`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    await client.close();
  });

  it('refuses a session to a token of a different tenant', async () => {
    const h = await start();
    const client = await connectMcpClient(`${base(h)}/`, await as.sign({ tenant_id: 'tenant-a' }));
    const sessionId = (client.transport as unknown as { sessionId?: string }).sessionId ?? '';
    const res = await fetch(`${base(h)}/`, {
      method: 'POST',
      headers: {
        ...MCP_HEADERS,
        'mcp-session-id': sessionId,
        'mcp-protocol-version': '2025-06-18',
        Authorization: `Bearer ${await as.sign({ tenant_id: 'tenant-b' })}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(res.status).toBe(404);
    await client.close();
  });

  it('rejects an oversized body with 413 before reading the token', async () => {
    const h = await start();
    const res = await fetch(`${base(h)}/`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${await as.sign()}` },
      body: JSON.stringify({ ...INITIALIZE, params: { junk: 'x'.repeat(300 * 1024) } }),
    });
    expect(res.status).toBe(413);
  });
});

describe('tenancy', () => {
  it('runs a tool call against the client bound to the token tenant', async () => {
    const h = await start();
    const client = await connectMcpClient(`${base(h)}/`, await as.sign({ tenant_id: 'tenant-a' }));
    const result = (await client.callTool({ name: 'list_collections', arguments: {} })) as { content: { text: string }[] };
    expect(result.content[0]?.text).toContain('col_tenant-a');
    expect(bound.map((b) => b.tenantId)).toEqual(['tenant-a']);
    await client.close();
  });

  it('binds each session to its own tenant', async () => {
    const h = await start();
    const a = await connectMcpClient(`${base(h)}/`, await as.sign({ tenant_id: 'tenant-a' }));
    const b = await connectMcpClient(`${base(h)}/`, await as.sign({ tenant_id: 'tenant-b', sub: 'user-2' }));
    const ra = (await a.callTool({ name: 'list_collections', arguments: {} })) as { content: { text: string }[] };
    const rb = (await b.callTool({ name: 'list_collections', arguments: {} })) as { content: { text: string }[] };
    expect(ra.content[0]?.text).toContain('col_tenant-a');
    expect(rb.content[0]?.text).toContain('col_tenant-b');
    expect(rb.content[0]?.text).not.toContain('tenant-a');
    await a.close();
    await b.close();
  });

  it('releases the tenant binding when the listener closes', async () => {
    const h = await start();
    const client = await connectMcpClient(`${base(h)}/`, await as.sign());
    await client.listTools();
    await h.close();
    handle = undefined;
    expect(released).toEqual(['tenant-a']);
  });
});

describe('transport security', () => {
  it('serves plain HTTP off localhost when TLS is terminated upstream', async () => {
    const h = await start({ host: '0.0.0.0', env: { LOOPMCP_TLS_TERMINATED_UPSTREAM: 'true' } });
    const res = await fetch(`http://127.0.0.1:${h.port}/.well-known/oauth-protected-resource`);
    expect(res.status).toBe(200);
  });

  it('refuses to start plain HTTP off localhost without the upstream-TLS declaration', async () => {
    await expect(start({ host: '0.0.0.0' })).rejects.toThrow(/without TLS/);
  });

  it('boots an HTTPS listener with a self-signed cert and serves the tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-mcp-tls-'));
    const prev = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
    try {
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
        '-days', '1', '-subj', '/CN=localhost',
      ], { stdio: 'ignore' });
      const tls = { cert: readFileSync(join(dir, 'cert.pem'), 'utf8'), key: readFileSync(join(dir, 'key.pem'), 'utf8') };
      const h = await start({ tls });
      process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
      const client = await connectMcpClient(`https://127.0.0.1:${h.port}/`, await as.sign());
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain('ask');
      await client.close();
    } finally {
      if (prev === undefined) delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
      else process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = prev;
      rmSync(dir, { recursive: true, force: true });
    }
    // Generating an RSA key with openssl and a TLS handshake: seconds on a loaded runner.
  }, 30_000);
});
