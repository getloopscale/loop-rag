/**
 * ROADMAP-dogfood DF1 (T1.1) — health / analytics + admin-keys security boundary.
 * Covers: GET /v1/healthz, GET /v1/analytics, and the admin-keys routes
 *         (POST/GET /v1/admin/keys) which are `rag:platform-admin`-gated — the ordinary
 *         dogfood key correctly gets 403 (least-privilege / anti-escalation), so this
 *         scenario dogfoods that SECURITY CONTRACT, not a happy-path mint.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const get = (p: string): Promise<Response> => ctx.fetch(`${ctx.baseUrl}${p}`);

  subs.push(
    await guard('healthz_200_status_ok', async () => {
      const res = await get('/v1/healthz');
      const body = (await res.json().catch(() => ({}))) as { status?: string };
      const ok = res.status === 200 && body.status === 'ok';
      return { name: 'healthz_200_status_ok', passed: ok, ...(ok ? {} : { error: `status ${res.status}` }) };
    }),
  );
  subs.push(await guard('analytics_200', async () => statusSub('analytics_200', (await get('/v1/analytics')).status, 200)));

  // admin keys are rag:platform-admin-gated — the dogfood key MUST be refused (403).
  subs.push(
    await guard('admin_key_mint_forbidden_403', async () =>
      statusSub(
        'admin_key_mint_forbidden_403',
        (await ctx.fetch(`${ctx.baseUrl}/v1/admin/keys`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: `dogfood-admin-${Date.now()}`, workspace_id: 'ws-dogfood' }),
        })).status,
        403,
      ),
    ),
  );
  subs.push(await guard('admin_keys_list_forbidden_403', async () => statusSub('admin_keys_list_forbidden_403', (await get('/v1/admin/keys')).status, 403)));

  return finalize('s011-health-analytics', subs, start);
}
