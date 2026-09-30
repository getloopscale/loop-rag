/**
 * Credential resolution and key minting under a request role that RLS binds (issue #241).
 *
 * WHY THIS FILE PROVISIONS ITS OWN ROLE. Every other test of the auth and mint paths
 * connects as the database owner, which row level security does not bind. Those tests
 * show the paths work for a superuser; they say nothing about a deployment whose request
 * role is NOSUPERUSER NOBYPASSRLS — the shape migration 0027 exists for. Issue #241 was
 * found on exactly that gap: the whole authenticated surface answered 503 and no test had
 * ever driven it through a role the policies apply to.
 *
 * The app is wired the way `server.ts` wires it: `pool` is the tenant-scoped view and
 * `rawPool` is the unscoped handle, both connected as the restricted role.
 *
 * @see packages/core/src/infrastructure/db/migrations/0027_rls_fail_closed.sql
 * @see tests/integration/tenant-isolation-rls.integration.test.ts — same role recipe
 */
import { tenantScopedPool } from 'looprag/tenant-isolation';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { resolveAuthVerifier } from '../../src/server/auth/api-key-pg-verifier.js';
import { hashApiKey } from '../../src/server/auth/api-key-verifier.js';

import { getPool } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const APP_ROLE = 'rag_app_credential_test';
const APP_PASSWORD = 'credential-test';
const BOOTSTRAP_TOKEN = 'bootstrap-token-for-credential-resolution-test';
const HOME_WS = 'default';
const TENANT_WS = 'ws_cred_rls_tenant';
const OWNER_WS = 'ws_cred_rls_owner';
const OWNER_USER = 'usr_cred_rls_owner';
const OWNER_KEY = 'rag_live_credential_rls_owner_key';

let restrictedRaw: pg.Pool;
let scoped: pg.Pool;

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
  await owner.query(`DELETE FROM api_keys WHERE workspace_id IN ($1, $2) OR name LIKE 'cred-rls-%'`, [
    TENANT_WS,
    OWNER_WS,
  ]);
  await owner.query(`DELETE FROM workspace_users WHERE user_id = $1`, [OWNER_USER]);
  await owner.query(`DELETE FROM users WHERE id = $1`, [OWNER_USER]);
  await owner.query(`DELETE FROM workspaces WHERE id IN ($1, $2)`, [TENANT_WS, OWNER_WS]);
}

function appUnderTest(): ReturnType<typeof createApp> {
  return createApp({ pool: scoped, rawPool: restrictedRaw });
}

async function mint(
  app: ReturnType<typeof createApp>,
  bearer: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request('/v1/admin/keys', {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describeIntegration('credential resolution under a request role bound by RLS (#241)', () => {
  beforeAll(async () => {
    const owner = await getPool();
    await dropRole(owner);
    await owner.query(
      `CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`,
    );
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
    );
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);

    const appUri = uriForRole(process.env['LOOPKNOWLEDGE_PG_URI'] ?? '', APP_ROLE, APP_PASSWORD);
    restrictedRaw = new pg.Pool({ connectionString: appUri, max: 4 });
    scoped = tenantScopedPool(new pg.Pool({ connectionString: appUri, max: 4 }));
  }, 120_000);

  beforeEach(async () => {
    const owner = await getPool();
    await removeFixtures(owner);
    await owner.query(
      `INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING`,
      [HOME_WS],
    );
    await owner.query(
      `INSERT INTO admin_bootstrap (id, consumed) VALUES (1, false)
       ON CONFLICT (id) DO UPDATE SET consumed = false, consumed_at = NULL`,
    );
    vi.stubEnv('LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN', BOOTSTRAP_TOKEN);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await restrictedRaw?.end();
    await scoped?.end();
    const owner = await getPool();
    await removeFixtures(owner);
    await dropRole(owner).catch(() => undefined);
  });

  it('the request role can actually be bound by RLS (guards against a vacuous suite)', async () => {
    const { rows } = await restrictedRaw.query<{ bypass: boolean; superuser: boolean }>(
      `SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]?.bypass).toBe(false);
    expect(rows[0]?.superuser).toBe(false);
  });

  it('answers 401, not 503, to a Bearer that matches no key', async () => {
    const res = await appUnderTest().request('/v1/admin/keys', {
      headers: { authorization: 'Bearer rag_live_bogus' },
    });

    expect(res.status).toBe(401);
  });

  it('mints the platform-admin key with the bootstrap token', async () => {
    const res = await mint(appUnderTest(), BOOTSTRAP_TOKEN, {
      name: 'cred-rls-platform-admin',
      workspace_id: HOME_WS,
      scopes: ['rag:platform-admin', 'rag:admin', 'rag:read', 'rag:write', 'rag:delete'],
    });

    expect(res.status).toBe(201);
    expect(((await res.json()) as { raw_key: string }).raw_key).toMatch(/^rag_live_/);
  });

  it('lets a platform-admin key mint a key for a tenant workspace that does not exist yet', async () => {
    const app = appUnderTest();
    const admin = await mint(app, BOOTSTRAP_TOKEN, {
      name: 'cred-rls-platform-admin',
      workspace_id: HOME_WS,
      scopes: ['rag:platform-admin', 'rag:admin'],
    });
    const adminKey = ((await admin.json()) as { raw_key: string }).raw_key;

    const res = await mint(app, adminKey, {
      name: 'cred-rls-tenant',
      workspace_id: TENANT_WS,
      scopes: ['rag:read', 'rag:write'],
    });

    expect(res.status).toBe(201);
  });

  it('authenticates a tenant key minted by the platform-admin key into its own workspace', async () => {
    const app = appUnderTest();
    const admin = await mint(app, BOOTSTRAP_TOKEN, {
      name: 'cred-rls-platform-admin',
      workspace_id: HOME_WS,
      scopes: ['rag:platform-admin', 'rag:admin'],
    });
    const adminKey = ((await admin.json()) as { raw_key: string }).raw_key;
    const tenant = await mint(app, adminKey, {
      name: 'cred-rls-tenant',
      workspace_id: TENANT_WS,
      scopes: ['rag:read'],
    });
    const tenantKey = ((await tenant.json()) as { raw_key?: string }).raw_key ?? '';

    const principal = await resolveAuthVerifier(restrictedRaw, {})!.resolvePrincipal(tenantKey);

    expect(principal?.workspaceId).toBe(TENANT_WS);
  });

  it('lets a platform-admin key rotate a key that lives in a tenant workspace', async () => {
    const app = appUnderTest();
    const admin = await mint(app, BOOTSTRAP_TOKEN, {
      name: 'cred-rls-platform-admin',
      workspace_id: HOME_WS,
      scopes: ['rag:platform-admin', 'rag:admin'],
    });
    const adminKey = ((await admin.json()) as { raw_key: string }).raw_key;
    const owner = await getPool();
    await owner.query(`INSERT INTO workspaces (id, name) VALUES ($1, $1)`, [TENANT_WS]);
    await owner.query(
      `INSERT INTO api_keys (id, workspace_id, name, key_hash, scopes)
       VALUES ('key_cred_rls_rotate', $1, 'cred-rls-rotate', $2, '["rag:read"]'::jsonb)`,
      [TENANT_WS, hashApiKey('rag_live_credential_rls_rotate_key')],
    );

    const res = await app.request(
      `/v1/admin/keys/key_cred_rls_rotate/rotate?workspace_id=${TENANT_WS}`,
      { method: 'POST', headers: { authorization: `Bearer ${adminKey}` } },
    );

    expect(res.status).toBe(201);
  });

  it("resolves an owner's key to role owner, not member", async () => {
    const owner = await getPool();
    await owner.query(`INSERT INTO workspaces (id, name) VALUES ($1, $1)`, [OWNER_WS]);
    await owner.query(`INSERT INTO users (id, email) VALUES ($1, 'owner@cred-rls.test')`, [OWNER_USER]);
    await owner.query(
      `INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [OWNER_WS, OWNER_USER],
    );
    await owner.query(
      `INSERT INTO api_keys (id, workspace_id, user_id, name, key_hash)
       VALUES ('key_cred_rls_owner', $1, $2, 'cred-rls-owner', $3)`,
      [OWNER_WS, OWNER_USER, hashApiKey(OWNER_KEY)],
    );

    const principal = await resolveAuthVerifier(restrictedRaw, {})!.resolvePrincipal(OWNER_KEY);

    expect(principal?.role).toBe('owner');
  });
});
