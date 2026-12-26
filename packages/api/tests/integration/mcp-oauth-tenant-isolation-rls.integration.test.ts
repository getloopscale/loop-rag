/**
 * The MCP host under a request role row level security binds (getloopscale/loop-runtime#477 step 6).
 *
 * The host runs the tools against looprag's API in-process, authenticated by a
 * per-session handle for the token's tenant — never by the caller's token. This file
 * proves that path against PostgreSQL itself: the pools connect as a NOSUPERUSER
 * NOBYPASSRLS role (the shape `rag_app` has in a deployment), the tenants' workspace
 * rows do not exist beforehand, and tenant B's token must not see what tenant A wrote.
 *
 * @see tests/integration/credential-resolution-rls.integration.test.ts — same role recipe
 * @see tests/contract/mcp-oauth-host.contract.test.ts — the same host over in-memory stores
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { tenantScopedPool } from 'looprag-core/tenant-isolation';
import {
  connectStreamableHttp,
  createTokenVerifier,
  loadOAuthConfig,
  type StreamableHttpHandle,
} from 'looprag-mcp/http';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { SessionHandleRegistry } from '../../src/server/mcp/session-handles.js';
import { createMcpTenantBinder } from '../../src/server/mcp/tenant-binder.js';
import { createWorkspaceProvisioner } from '../../src/server/mcp/workspace-provisioner.js';
import { startOAuthFixture, TEST_RESOURCE, type OAuthFixture } from '../support/oauth-fixture.js';

import { getPool } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const APP_ROLE = 'rag_app_mcp_host_test';
const APP_PASSWORD = 'mcp-host-test';
const TENANT_A = 'mcp_rls_tenant_a';
const TENANT_B = 'mcp_rls_tenant_b';

interface ToolResult {
  content: { text: string }[];
  isError?: boolean;
}

let as: OAuthFixture;
let restrictedRaw: pg.Pool;
let scoped: pg.Pool;
let handle: StreamableHttpHandle;
const clients: Client[] = [];

function uriForRole(uri: string, role: string, password: string): string {
  const parsed = new URL(uri);
  parsed.username = role;
  parsed.password = password;
  return parsed.toString();
}

async function dropRole(owner: pg.Pool): Promise<void> {
  const exists = await owner.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [APP_ROLE]);
  if (exists.rowCount === 0) return;
  await owner.query(`DROP OWNED BY ${APP_ROLE}`);
  await owner.query(`DROP ROLE IF EXISTS ${APP_ROLE}`);
}

async function removeFixtures(owner: pg.Pool): Promise<void> {
  await owner.query(`DELETE FROM workspaces WHERE id IN ($1, $2)`, [TENANT_A, TENANT_B]);
}

async function connect(tenantId: string): Promise<Client> {
  const client = new Client({ name: 'rls-host-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${handle.port}/`), {
    requestInit: { headers: { Authorization: `Bearer ${await as.tokenFor(tenantId)}` } },
  });
  await client.connect(transport as unknown as Parameters<typeof client.connect>[0]);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

describeIntegration('MCP host tenancy under a request role bound by RLS (#477)', () => {
  beforeAll(async () => {
    as = await startOAuthFixture();
    const owner = await getPool();
    await dropRole(owner);
    await owner.query(`CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`);
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);
    const appUri = uriForRole(process.env['LOOPRAG_PG_URI'] ?? '', APP_ROLE, APP_PASSWORD);
    restrictedRaw = new pg.Pool({ connectionString: appUri, max: 4 });
    scoped = tenantScopedPool(new pg.Pool({ connectionString: appUri, max: 4 }));
  }, 120_000);

  beforeEach(async () => {
    await removeFixtures(await getPool());
    const registry = new SessionHandleRegistry();
    const app = createApp({ pool: scoped, rawPool: restrictedRaw, authVerifier: registry });
    const oauth = loadOAuthConfig({ LOOPRAG_MCP_RESOURCE: TEST_RESOURCE, LOOPRAG_MCP_OAUTH_ISSUER: as.issuer });
    handle = await connectStreamableHttp({
      host: '127.0.0.1',
      port: 0,
      oauth,
      verifier: createTokenVerifier(oauth),
      log: () => undefined,
      bindTenant: createMcpTenantBinder({ app, registry, ensureWorkspace: createWorkspaceProvisioner(scoped) }),
    });
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => undefined);
    await handle.close();
  });

  afterAll(async () => {
    await restrictedRaw?.end();
    await scoped?.end();
    const owner = await getPool();
    await removeFixtures(owner);
    await dropRole(owner).catch(() => undefined);
    await as?.close();
  });

  it('the request role is actually bound by RLS (guards against a vacuous suite)', async () => {
    const { rows } = await restrictedRaw.query<{ bypass: boolean; superuser: boolean }>(
      `SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ bypass: false, superuser: false });
  });

  it('provisions the tenant workspace under RLS and writes the collection into it', async () => {
    const a = await connect(TENANT_A);
    const created = await call(a, 'create_collection', { name: 'a-secret' });
    expect(created.isError).not.toBe(true);

    const owner = await getPool();
    const { rows } = await owner.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM collections WHERE name = 'a-secret' AND workspace_id IN ($1, $2)`,
      [TENANT_A, TENANT_B],
    );
    expect(rows).toEqual([{ workspace_id: TENANT_A }]);
  });

  it("does not let tenant B's token read tenant A's collections", async () => {
    const a = await connect(TENANT_A);
    await call(a, 'create_collection', { name: 'a-secret' });

    const b = await connect(TENANT_B);
    const listedByB = await call(b, 'list_collections');
    expect(listedByB.isError).not.toBe(true);
    expect(listedByB.content[0]?.text).not.toContain('a-secret');

    const listedByA = await call(a, 'list_collections');
    expect(listedByA.content[0]?.text).toContain('a-secret');
  });

  it('gives each tenant its own namespace for collection names', async () => {
    const a = await connect(TENANT_A);
    const b = await connect(TENANT_B);
    expect((await call(a, 'create_collection', { name: 'shared-name' })).isError).not.toBe(true);
    expect((await call(b, 'create_collection', { name: 'shared-name' })).isError).not.toBe(true);
  });
});
