/**
 * ROADMAP-dogfood DF1 (T1.3) — members lifecycle.
 * Covers: POST /v1/members, GET /v1/members, PATCH /v1/members/:user_id, DELETE /v1/members/:user_id.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  let userId = '';
  const email = `dogfood-member-${Date.now()}@example.com`;

  subs.push(
    await guard('add_member_2xx', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/members`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, role: 'member' }),
      });
      const body = (await res.json().catch(() => ({}))) as { user_id?: string };
      userId = body.user_id ?? '';
      return statusSub('add_member_2xx', res.status, 200, 201);
    }),
  );

  subs.push(
    await guard('list_contains_member', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/members`);
      const body = (await res.json().catch(() => ({ items: [] }))) as { items?: { email?: string }[] };
      const found = (body.items ?? []).some((m) => m.email === email);
      return { name: 'list_contains_member', passed: res.status === 200 && found, ...(found ? {} : { error: 'member not in list' }) };
    }),
  );

  if (userId !== '') {
    subs.push(
      await guard('update_role_2xx', async () =>
        statusSub(
          'update_role_2xx',
          (await ctx.fetch(`${ctx.baseUrl}/v1/members/${userId}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ role: 'admin' }),
          })).status,
          200,
        ),
      ),
    );
    subs.push(
      await guard('remove_member_2xx', async () =>
        statusSub('remove_member_2xx', (await ctx.fetch(`${ctx.baseUrl}/v1/members/${userId}`, { method: 'DELETE' })).status, 200, 204),
      ),
    );
  }

  return finalize('s009-members', subs, start);
}
