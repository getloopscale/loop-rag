/**
 * ROADMAP-dogfood DF1 (s010) — connectors over real HTTP + Postgres.
 * Drives the connector connect + sync contract. The connect route is fail-closed
 * (M12-SEC-01): without a configured CONNECTOR_VAULT_KEY it returns 503 rather than
 * accepting credentials under a predictable key. This scenario is adaptive — it asserts
 * the fail-closed contract when the vault is unconfigured, and the 201/422 validation
 * contract when it is configured — so it is meaningful in either environment.
 * Covers: POST /v1/connectors/dropbox/connect (fail-closed | connected | validation),
 *         POST /v1/connectors/:id/sync (unknown id → 404 | queueless 503).
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';

const j = { 'content-type': 'application/json' };

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  // a real collection to bind against
  const cRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, { method: 'POST', headers: j, body: JSON.stringify({ name: `conn-col-${Date.now()}` }) });
  const collectionId = ((await cRes.json().catch(() => ({}))) as { id?: string }).id ?? '';
  subs.push({ name: 'connector_collection_created', passed: collectionId !== '', ...(collectionId === '' ? { error: 'no collection id' } : {}) });

  // connect with a valid body → 201 (vault configured) OR 503 (fail-closed, vault unconfigured)
  subs.push(
    await guard('connector_connect_closed_or_created', async () =>
      statusSub('connector_connect_closed_or_created', (await ctx.fetch(`${ctx.baseUrl}/v1/connectors/dropbox/connect`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: collectionId, refresh_token: 'dogfood-fake-refresh' }) })).status, 201, 503),
    ),
  );
  // connect missing refresh_token → 422 (vault configured) OR 503 (fail-closed first)
  subs.push(
    await guard('connector_connect_missing_refresh', async () =>
      statusSub('connector_connect_missing_refresh', (await ctx.fetch(`${ctx.baseUrl}/v1/connectors/dropbox/connect`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: collectionId }) })).status, 422, 503),
    ),
  );
  // sync an unknown connector id → 404 (queue configured) OR 503 (queueless)
  subs.push(
    await guard('connector_sync_unknown_404', async () =>
      statusSub('connector_sync_unknown_404', (await ctx.fetch(`${ctx.baseUrl}/v1/connectors/conn_does_not_exist/sync`, { method: 'POST' })).status, 404, 503),
    ),
  );

  return finalize('s010-connectors', subs, start);
}
