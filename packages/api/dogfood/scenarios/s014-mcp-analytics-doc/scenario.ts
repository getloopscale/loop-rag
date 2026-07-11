/**
 * ROADMAP-dogfood M21 (s014) — the two remaining surface gaps closed:
 *  (1) MCP `get_analytics` tool (the MCP was missing an analytics surface), and
 *  (2) the SDK document lifecycle driven end-to-end via `ctx.sdk` (createRaw → poll ready →
 *      chunks → elements), proving the typed client mirrors `/v1/documents/*`.
 * Real HTTP + Postgres + OpenAI.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, type Sub } from '../../_helpers/dogfood-assert.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

  // ── MCP get_analytics tool (real analytics through the edge) ──
  subs.push(
    await guard('mcp_get_analytics', async () => {
      const res = await ctx.mcp.callTool('get_analytics', {});
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true && text.includes('Retrievals');
      return { name: 'mcp_get_analytics', passed, ...(passed ? {} : { error: `isError=${res.isError === true} text=${text.slice(0, 60)}` }) };
    }),
  );

  // ── SDK document lifecycle: createRaw → poll ready → chunks → elements ──
  const col = await ctx.sdk.collections.create({ name: `s014-col-${nonce}` });
  subs.push({ name: 'sdk_collection_create', passed: col.id.startsWith('col_') });

  let docId = '';
  subs.push(
    await sdkSub('sdk_document_create_raw', async () => {
      const doc = await ctx.sdk.documents.createRaw({
        collection_id: col.id,
        content: 'The tallest mountain is Mount Everest. It stands 8849 meters above sea level.',
        name: `s014-doc-${nonce}`,
      } as never);
      docId = doc.id;
      return docId.startsWith('doc_');
    }),
  );

  if (docId !== '') {
    // poll to ready via the SDK (real worker + embeddings)
    let status = 'unknown';
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      status = (await ctx.sdk.documents.retrieve(docId)).status;
      if (status === 'ready' || status === 'failed') break;
      await sleep(500);
    }
    subs.push({ name: 'sdk_document_ready', passed: status === 'ready', ...(status === 'ready' ? {} : { error: `status=${status}` }) });

    if (status === 'ready') {
      subs.push(await sdkSub('sdk_document_chunks', async () => (await ctx.sdk.chunks.listByDocument(docId)).items.length > 0));
      subs.push(await sdkSub('sdk_document_elements', async () => Array.isArray((await ctx.sdk.elements.listByDocument(docId)).items)));
    }
  }

  return finalize('s014-mcp-analytics-doc', subs, start);
}
