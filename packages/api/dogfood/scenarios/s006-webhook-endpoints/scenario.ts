/**
 * ROADMAP-dogfood DF1 (T1.4) — webhook endpoints lifecycle + deliveries.
 * Covers: POST/GET/GET:id/PATCH/DELETE /v1/webhook_endpoints, GET /v1/webhook_deliveries.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  let id = '';

  subs.push(
    await guard('create_201_with_id', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `dogfood-wh-${Date.now()}`, url: 'https://example.com/dogfood-hook' }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string };
      id = body.id ?? '';
      return { name: 'create_201_with_id', passed: res.status === 201 && id !== '', ...(res.status === 201 && id !== '' ? {} : { error: `status ${res.status}, id=${id || 'none'}` }) };
    }),
  );

  subs.push(
    await guard('list_contains_id', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints`);
      const body = (await res.json().catch(() => ({ items: [] }))) as { items?: { id?: string }[] };
      const found = (body.items ?? []).some((w) => w.id === id);
      return { name: 'list_contains_id', passed: res.status === 200 && found, ...(found ? {} : { error: 'id not in list' }) };
    }),
  );

  if (id !== '') {
    subs.push(await guard('retrieve_200', async () => statusSub('retrieve_200', (await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints/${id}`)).status, 200)));
    subs.push(
      await guard('update_200', async () =>
        statusSub('update_200', (await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints/${id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ active: false }),
        })).status, 200),
      ),
    );
    subs.push(await guard('delete_2xx', async () => statusSub('delete_2xx', (await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints/${id}`, { method: 'DELETE' })).status, 200, 204)));
    subs.push(await guard('get_after_delete_404', async () => statusSub('get_after_delete_404', (await ctx.fetch(`${ctx.baseUrl}/v1/webhook_endpoints/${id}`)).status, 404)));
  }

  subs.push(await guard('deliveries_list_200', async () => statusSub('deliveries_list_200', (await ctx.fetch(`${ctx.baseUrl}/v1/webhook_deliveries`)).status, 200)));

  return finalize('s006-webhook-endpoints', subs, start);
}
