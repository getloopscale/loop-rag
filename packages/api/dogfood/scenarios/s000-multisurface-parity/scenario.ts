/**
 * ROADMAP-dogfood DF0 (T2.1) — the multi-surface parity proof.
 *
 * Drives ONE journey (create + list collections) through all three surfaces the dogfood
 * runner now injects — raw HTTP (`fetch`), the SDK (`sdk`), and the MCP protocol (`mcp`) —
 * and asserts they AGREE: a collection created via any surface is visible via every
 * surface. This is the concrete evidence that DF0's multi-surface contract works and that
 * the surfaces stay in parity (memory: verify the SDK against the live handlers).
 *
 * Collections-only ⇒ no OpenAI cost; real HTTP + real Postgres.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';

interface Sub {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

const COL_ID = /^col_[a-z0-9]+$/;

/** Extract collection ids from a raw HTTP list response (tolerant of `data`/`items`). */
function idsFrom(body: unknown): string[] {
  const b = body as { data?: unknown; items?: unknown };
  const arr = (Array.isArray(b.data) ? b.data : Array.isArray(b.items) ? b.items : []) as {
    id?: unknown;
  }[];
  return arr.map((x) => x.id).filter((id): id is string => typeof id === 'string');
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const nonce = `${Date.now()}`;
  let fetchId = '';
  let sdkId = '';

  // 1) create via raw HTTP fetch
  try {
    const res = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `parity-fetch-${nonce}` }),
    });
    const body = (await res.json()) as { id?: string };
    fetchId = body.id ?? '';
    subs.push({
      name: 'create_via_fetch',
      passed: res.status === 201 && COL_ID.test(fetchId),
      error: res.status === 201 ? undefined : `status ${res.status}`,
    });
  } catch (err) {
    subs.push({ name: 'create_via_fetch', passed: false, error: err instanceof Error ? err.message : String(err) });
  }

  // 2) create via SDK
  try {
    const col = await ctx.sdk.collections.create({ name: `parity-sdk-${nonce}` });
    sdkId = col.id;
    subs.push({ name: 'create_via_sdk', passed: COL_ID.test(sdkId) });
  } catch (err) {
    subs.push({ name: 'create_via_sdk', passed: false, error: err instanceof Error ? err.message : String(err) });
  }

  // 3) MCP list_collections sees BOTH created collections
  try {
    const res = await ctx.mcp.callTool('list_collections', { limit: 100 });
    const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
    const seesBoth = fetchId !== '' && sdkId !== '' && text.includes(fetchId) && text.includes(sdkId);
    subs.push({ name: 'mcp_list_sees_both', passed: seesBoth, error: seesBoth ? undefined : 'MCP view missing a created id' });
  } catch (err) {
    subs.push({ name: 'mcp_list_sees_both', passed: false, error: err instanceof Error ? err.message : String(err) });
  }

  // 4) SDK list AND raw HTTP list agree with each other (and both contain both ids)
  try {
    const sdkPage = await ctx.sdk.collections.list({ limit: 100 });
    const sdkIds = new Set(sdkPage.items.map((c) => c.id));
    const httpRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections?limit=100`);
    const httpIds = new Set(idsFrom(await httpRes.json()));
    const bothInSdk = sdkIds.has(fetchId) && sdkIds.has(sdkId);
    const bothInHttp = httpIds.has(fetchId) && httpIds.has(sdkId);
    subs.push({
      name: 'sdk_and_http_parity',
      passed: bothInSdk && bothInHttp,
      error: bothInSdk && bothInHttp ? undefined : `sdk⊇both=${bothInSdk} http⊇both=${bothInHttp}`,
    });
  } catch (err) {
    subs.push({ name: 'sdk_and_http_parity', passed: false, error: err instanceof Error ? err.message : String(err) });
  }

  const passed = subs.filter((s) => s.passed).length;
  const failed = subs.length - passed;
  return {
    id: 's000-multisurface-parity',
    outcome: failed === 0 ? 'pass' : passed === 0 ? 'fail' : 'partial',
    sub_cases: subs.length,
    passed,
    failed,
    duration_ms: Date.now() - start,
    ...(failed > 0 ? { errors: subs.filter((s) => !s.passed).map((s) => `${s.name}: ${s.error ?? 'failed'}`) } : {}),
  };
}
