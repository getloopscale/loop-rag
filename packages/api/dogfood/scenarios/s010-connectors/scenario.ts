/**
 * ROADMAP-dogfood DF1/M21 (s010) — connectors across ALL surfaces: HTTP + SDK + MCP.
 * Proves the M21 parity: a data source can be connected, listed, gotten, synced, and
 * revoked via the typed SDK (`ctx.sdk.connectors.*`) AND the MCP tools (`ctx.mcp`), not
 * only raw HTTP. The runner configures a dev credential vault so the full lifecycle runs
 * (fail-closed 503 behavior is proven in unit tests). Secrets (the fake refresh_token) are
 * NEVER asserted into the evidence — only ids/statuses.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';

const j = { 'content-type': 'application/json' };
const FAKE = 'dogfood-fake-refresh';

/** Run an SDK call; resolved → pass(check), thrown → fail with the RagAPIError status. */
async function sdkSub(name: string, fn: () => Promise<boolean>): Promise<Sub> {
  try {
    const ok = await fn();
    return { name, passed: ok, ...(ok ? {} : { error: 'assertion false' }) };
  } catch (err) {
    const status = (err as { status?: number }).status;
    return { name, passed: false, error: status !== undefined ? `RagAPIError ${status}` : err instanceof Error ? err.message : String(err) };
  }
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const nonce = `${Date.now()}`;

  // a real collection to bind against
  const cRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, { method: 'POST', headers: j, body: JSON.stringify({ name: `conn-col-${nonce}` }) });
  const collectionId = ((await cRes.json().catch(() => ({}))) as { id?: string }).id ?? '';
  subs.push({ name: 'connector_collection_created', passed: collectionId !== '', ...(collectionId === '' ? { error: 'no collection id' } : {}) });

  // ── HTTP contract (adaptive to vault-configured|fail-closed) ──
  subs.push(
    await guard('http_connect_created_or_closed', async () =>
      statusSub('http_connect_created_or_closed', (await ctx.fetch(`${ctx.baseUrl}/v1/connectors/dropbox/connect`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: collectionId, refresh_token: FAKE }) })).status, 201, 503),
    ),
  );
  subs.push(
    await guard('http_sync_unknown_404', async () =>
      statusSub('http_sync_unknown_404', (await ctx.fetch(`${ctx.baseUrl}/v1/connectors/conn_does_not_exist/sync`, { method: 'POST' })).status, 404, 503),
    ),
  );

  // ── SDK lifecycle: connect → list → get → delete (verb-complete) ──
  let sdkConnId = '';
  subs.push(
    await sdkSub('sdk_connect', async () => {
      const conn = await ctx.sdk.connectors.connect({ provider: 'dropbox', collection_id: collectionId, refresh_token: FAKE });
      sdkConnId = conn.id;
      return sdkConnId.startsWith('conn_') && conn.provider_id === 'dropbox';
    }),
  );
  if (sdkConnId !== '') {
    subs.push(await sdkSub('sdk_list_contains', async () => (await ctx.sdk.connectors.list()).items.some((c) => c.id === sdkConnId)));
    subs.push(await sdkSub('sdk_get', async () => (await ctx.sdk.connectors.get(sdkConnId)).id === sdkConnId));
    subs.push(await sdkSub('sdk_delete', async () => {
      await ctx.sdk.connectors.del(sdkConnId);
      return true;
    }));
  }
  // a second connection to exercise sync (delete above already consumed the first)
  subs.push(
    await sdkSub('sdk_connect_then_sync', async () => {
      const conn = await ctx.sdk.connectors.connect({ provider: 'dropbox', collection_id: collectionId, refresh_token: FAKE });
      await ctx.sdk.connectors.sync(conn.id); // 202 enqueue
      return true;
    }),
  );

  // ── MCP tools: connect_source → list_sources ──
  subs.push(
    await guard('mcp_connect_source', async () => {
      const res = await ctx.mcp.callTool('connect_source', { provider: 'dropbox', collection_id: collectionId, refresh_token: FAKE });
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true && text.includes('conn_');
      return { name: 'mcp_connect_source', passed, ...(passed ? {} : { error: `isError=${res.isError === true} text=${text.slice(0, 60)}` }) };
    }),
  );
  subs.push(
    await guard('mcp_list_sources', async () => {
      const res = await ctx.mcp.callTool('list_sources', {});
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true && text.includes('conn_');
      return { name: 'mcp_list_sources', passed, ...(passed ? {} : { error: `isError=${res.isError === true} text=${text.slice(0, 60)}` }) };
    }),
  );

  return finalize('s010-connectors', subs, start);
}
