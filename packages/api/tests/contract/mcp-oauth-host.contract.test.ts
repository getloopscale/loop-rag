/**
 * The MCP host (getloopscale/loop-runtime#477 step 6): an OAuth resource server whose tools run
 * against looprag's own API IN-PROCESS, as the token's tenant, without forwarding
 * the caller's token.
 *
 * Wired the way `src/mcp.ts` wires it — `createApp` authenticated ONLY by the session
 * handle registry, `connectStreamableHttp` validating real RS256 tokens against a local
 * JWKS — over the in-memory stores. The same proof against PostgreSQL row level
 * security lives in tests/integration/mcp-oauth-tenant-isolation-rls.integration.test.ts.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  connectStreamableHttp,
  createTokenVerifier,
  loadOAuthConfig,
  type StreamableHttpHandle,
} from 'looprag-mcp/http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createMcpTenantBinder } from '../../src/server/mcp/tenant-binder.js';
import { SessionHandleRegistry } from '../../src/server/mcp/session-handles.js';
import { startOAuthFixture, TEST_RESOURCE, type OAuthFixture } from '../support/oauth-fixture.js';

interface ToolResult {
  content: { text: string }[];
  isError?: boolean;
}

let as: OAuthFixture;
let handle: StreamableHttpHandle;
let registry: SessionHandleRegistry;
let provisioned: string[];
let seenAuthorization: string[];
const clients: Client[] = [];
let listenerClosed = false;

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'host-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${handle.port}/mcp/rag`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport as unknown as Parameters<typeof client.connect>[0]);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

beforeAll(async () => {
  as = await startOAuthFixture();
});

afterAll(async () => {
  await as.close();
});

beforeEach(async () => {
  registry = new SessionHandleRegistry();
  provisioned = [];
  seenAuthorization = [];
  const app = createApp({ authVerifier: registry });
  const oauth = loadOAuthConfig({ LOOPRAG_MCP_RESOURCE: TEST_RESOURCE, LOOPRAG_MCP_OAUTH_ISSUER: as.issuer });
  handle = await connectStreamableHttp({
    host: '127.0.0.1',
    port: 0,
    oauth,
    verifier: createTokenVerifier(oauth),
    log: () => undefined,
    bindTenant: createMcpTenantBinder({
      app: {
        fetch: (request: Request) => {
          seenAuthorization.push(request.headers.get('authorization') ?? '');
          return app.fetch(request);
        },
      },
      registry,
      ensureWorkspace: (tenantId) => {
        provisioned.push(tenantId);
        return Promise.resolve();
      },
    }),
  });
});

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  if (!listenerClosed) await handle.close();
  listenerClosed = false;
});

describe('MCP host — tenancy without token passthrough', () => {
  it('runs a tool call in the token tenant', async () => {
    const a = await connect(await as.tokenFor('tenant-a'));
    const created = await call(a, 'create_collection', { name: 'a-secret' });
    expect(created.isError).not.toBe(true);
    const listed = await call(a, 'list_collections');
    expect(listed.content[0]?.text).toContain('a-secret');
  });

  it("does not let tenant B's token read tenant A's collections", async () => {
    const a = await connect(await as.tokenFor('tenant-a'));
    await call(a, 'create_collection', { name: 'a-secret' });

    const b = await connect(await as.tokenFor('tenant-b'));
    const listed = await call(b, 'list_collections');
    expect(listed.content[0]?.text).not.toContain('a-secret');
  });

  it('provisions the workspace of the token tenant before its first tool call', async () => {
    await connect(await as.tokenFor('tenant-a'));
    expect(provisioned).toEqual(['tenant-a']);
  });

  it('never forwards the caller token to the API', async () => {
    const token = await as.tokenFor('tenant-a');
    const a = await connect(token);
    await call(a, 'list_collections');
    expect(seenAuthorization.length).toBeGreaterThan(0);
    for (const header of seenAuthorization) {
      expect(header).not.toContain(token);
      expect(header).toMatch(/^Bearer mcp_session_/);
    }
  });

  it('revokes the session credential when the session ends', async () => {
    const a = await connect(await as.tokenFor('tenant-a'));
    await call(a, 'list_collections');
    expect(registry.size()).toBe(1);
    await a.close();
    clients.splice(0);
    await handle.close();
    listenerClosed = true;
    expect(registry.size()).toBe(0);
  });

  it('grants the session data verbs only, never key or member management', async () => {
    const a = await connect(await as.tokenFor('tenant-a'));
    await call(a, 'list_collections');
    const [handleId] = seenAuthorization.map((h) => h.replace(/^Bearer /, ''));
    const principal = await registry.resolvePrincipal(handleId ?? '');
    expect(principal).toEqual({ agentId: expect.any(String) as string, workspaceId: 'tenant-a', userId: null, role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] });
  });
});
