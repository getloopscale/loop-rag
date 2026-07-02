/**
 * M12 edge-admin-mint — `/v1/admin/keys` mint surface (the broker's entry point).
 *
 * Distinct from the role-gated `/v1/api_keys` management surface: these routes are
 * SCOPE-gated (`rag:admin`) and mint `rag_live_*` keys bound to `{workspace_id,
 * scopes}` PINNED to role `member` (the store binds `user_id=null`, so the
 * role-join miss yields `member` — a minted data key can NEVER satisfy
 * `requireRole('admin')`). Anti-escalation (two axes): minting `rag:platform-admin`
 * OR for a foreign `workspace_id` requires the caller to hold `rag:platform-admin`.
 * A single-use bootstrap token mints the first admin key (consume-first).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/edge-admin-mint-blueprint.md
 * @see theo-memory/packages/api/src/server/handlers/admin-keys.ts
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';

import { BOOTSTRAP_SUBJECT } from '../auth/api-key-pg-verifier.js';
import { scopeSatisfies } from '../auth/scope-hierarchy.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { ApiKeysRepository } from '../store/api-keys-store.js';

import { readJsonBody } from './_internal/helpers.js';

const MAX_NAME_LEN = 200;
const PLATFORM_ADMIN = 'rag:platform-admin';

/** The scopes a minted key may carry — unknown scopes are rejected (422). */
const VALID_SCOPES = new Set<string>([
  'rag:read',
  'rag:write',
  'rag:delete',
  'rag:admin',
  PLATFORM_ADMIN,
]);

/**
 * Injected deps. `bootstrapConsumer` is the pool-backed `consumeBootstrap` at the
 * composition root (undefined in unit tests / when no pool — the bootstrap path
 * then returns 503). DIP: the handler never reaches for a pool directly.
 */
export interface AdminKeysDeps {
  readonly apiKeysRepo: ApiKeysRepository;
  readonly bootstrapConsumer?: () => Promise<boolean>;
}

/** Validate + dedupe the requested scopes; returns the offending scope on failure. */
function validateScopes(raw: unknown): { scopes: string[] } | { invalid: string } {
  if (!Array.isArray(raw)) return { invalid: '(scopes must be an array)' };
  const out = new Set<string>();
  for (const s of raw) {
    if (typeof s !== 'string' || !VALID_SCOPES.has(s)) return { invalid: String(s) };
    out.add(s);
  }
  return { scopes: [...out] };
}

export function registerAdminKeysRoutes(app: OpenAPIHono, deps: AdminKeysDeps): void {
  const { apiKeysRepo, bootstrapConsumer } = deps;

  app.post('/v1/admin/keys', requireScopeOnPrincipal('rag:admin'), async (c) => {
    const principal = getPrincipal(c);
    const body = await readJsonBody<Record<string, unknown>>(c);

    const name = body['name'];
    if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_LEN) {
      return jsonErr(c, 422, { error: 'invalid_mint_params', message: `'name' must be a non-empty string ≤ ${MAX_NAME_LEN} chars` });
    }
    const scopeResult = validateScopes(body['scopes']);
    if ('invalid' in scopeResult) {
      return jsonErr(c, 422, { error: 'unknown_scope', message: `unknown or invalid scope: ${scopeResult.invalid}` });
    }
    const scopes = scopeResult.scopes;

    const rawWs = body['workspace_id'];
    if (rawWs !== undefined && typeof rawWs !== 'string') {
      return jsonErr(c, 422, { error: 'invalid_mint_params', message: "'workspace_id' must be a string when provided" });
    }
    const isBootstrap = principal.userId === BOOTSTRAP_SUBJECT;
    // EC-3: a bootstrap mint targets an arbitrary tenant → workspace_id is required
    // (else the first admin key would silently bind to the default workspace).
    if (isBootstrap && rawWs === undefined) {
      return jsonErr(c, 422, { error: 'missing_workspace_id', message: 'bootstrap mint requires an explicit workspace_id' });
    }
    const targetWs = rawWs ?? principal.workspaceId;

    // Anti-escalation (two axes): crossing tenants OR minting platform-admin both
    // require the caller to hold rag:platform-admin.
    if (targetWs !== principal.workspaceId && !scopeSatisfies(principal.scopes, PLATFORM_ADMIN)) {
      return jsonErr(c, 403, { error: 'insufficient_scope', message: 'minting for a foreign workspace requires rag:platform-admin' });
    }
    if (scopes.includes(PLATFORM_ADMIN) && !scopeSatisfies(principal.scopes, PLATFORM_ADMIN)) {
      return jsonErr(c, 403, { error: 'insufficient_scope', message: 'minting rag:platform-admin requires holding rag:platform-admin' });
    }

    // Consume-first: flip the bootstrap BEFORE minting so two concurrent bootstrap
    // mints can never both succeed (the second gets 403).
    if (isBootstrap) {
      if (bootstrapConsumer === undefined) {
        return jsonErr(c, 503, { error: 'bootstrap_unavailable', message: 'bootstrap is not configured on this deployment' });
      }
      const consumed = await bootstrapConsumer();
      if (!consumed) {
        return jsonErr(c, 403, { error: 'bootstrap_already_consumed', message: 'the bootstrap token has already been used' });
      }
    }

    const result = await apiKeysRepo.mint(targetWs, { name: name.trim(), scopes });
    return c.json(result, 201);
  });

  // EC-1: GET/DELETE/rotate apply the SAME foreign-workspace anti-escalation.
  const resolveTargetWs = (c: Context): { ws: string } | { forbidden: true } => {
    const principal = getPrincipal(c);
    const q = c.req.query('workspace_id');
    const ws = q ?? principal.workspaceId;
    if (ws !== principal.workspaceId && !scopeSatisfies(principal.scopes, PLATFORM_ADMIN)) {
      return { forbidden: true };
    }
    return { ws };
  };

  app.get('/v1/admin/keys', requireScopeOnPrincipal('rag:admin'), async (c) => {
    const t = resolveTargetWs(c);
    if ('forbidden' in t) return jsonErr(c, 403, { error: 'insufficient_scope', message: 'listing a foreign workspace requires rag:platform-admin' });
    const keys = await apiKeysRepo.list(t.ws);
    return c.json({ items: keys }, 200);
  });

  app.delete('/v1/admin/keys/:id', requireScopeOnPrincipal('rag:admin'), async (c) => {
    const t = resolveTargetWs(c);
    if ('forbidden' in t) return jsonErr(c, 403, { error: 'insufficient_scope', message: 'revoking in a foreign workspace requires rag:platform-admin' });
    const id = c.req.param('id');
    const ok = await apiKeysRepo.revoke(t.ws, id);
    if (!ok) return jsonErr(c, 404, { error: 'admin_key_not_found', id });
    return c.body(null, 204);
  });

  app.post('/v1/admin/keys/:id/rotate', requireScopeOnPrincipal('rag:admin'), async (c) => {
    const t = resolveTargetWs(c);
    if ('forbidden' in t) return jsonErr(c, 403, { error: 'insufficient_scope', message: 'rotating in a foreign workspace requires rag:platform-admin' });
    const id = c.req.param('id');
    // EC-2: 404 BEFORE minting when the id is unknown/foreign — never mint an orphan.
    const existing = (await apiKeysRepo.list(t.ws)).find((k) => k.id === id && k.revoked_at === null);
    if (existing === undefined) return jsonErr(c, 404, { error: 'admin_key_not_found', id });
    await apiKeysRepo.revoke(t.ws, id);
    const result = await apiKeysRepo.mint(t.ws, { name: existing.name, scopes: existing.scopes ?? [] });
    return c.json(result, 201);
  });
}
