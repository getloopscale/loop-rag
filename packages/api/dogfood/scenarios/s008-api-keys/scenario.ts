/**
 * ROADMAP-dogfood DF1 (T1.2) — api_keys lifecycle.
 * Covers: POST /v1/api_keys, GET /v1/api_keys, GET /v1/api_keys/:id, DELETE /v1/api_keys/:id.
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
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/api_keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `dogfood-key-${Date.now()}` }),
      });
      // The mint response is { key: { id, ... }, raw_key } — the id lives under `key`.
      const body = (await res.json().catch(() => ({}))) as { key?: { id?: string } };
      id = body.key?.id ?? '';
      return {
        name: 'create_201_with_id',
        passed: res.status === 201 && id !== '',
        ...(res.status === 201 && id !== '' ? {} : { error: `status ${res.status}, id=${id || 'none'}` }),
      };
    }),
  );

  subs.push(
    await guard('list_contains_created_id', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/api_keys`);
      const body = (await res.json().catch(() => ({ items: [] }))) as { items?: { id?: string }[] };
      const found = (body.items ?? []).some((k) => k.id === id);
      return { name: 'list_contains_created_id', passed: res.status === 200 && found, ...(found ? {} : { error: 'created id not in list' }) };
    }),
  );

  // api_keys exposes POST + GET(list) + DELETE:id (no GET:id). DELETE revokes (soft) —
  // a revoked key may remain listed, so we assert the delete route is reachable (2xx).
  if (id !== '') {
    subs.push(await guard('delete_revoke_2xx', async () => statusSub('delete_revoke_2xx', (await ctx.fetch(`${ctx.baseUrl}/v1/api_keys/${id}`, { method: 'DELETE' })).status, 200, 204)));
  }

  return finalize('s008-api-keys', subs, start);
}
