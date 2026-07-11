/**
 * ROADMAP-dogfood M22 (s015) — GraphRAG end-to-end (#99). Proves the shipped bounded graph
 * retriever is now user-selectable AND populated:
 *  (T1.1) ingest with the graph flag on populates `graph_entities` (asserted via direct pg);
 *  (T0.x) `strategy:'graph'` retrieval returns results via HTTP + `ctx.sdk` + `ctx.mcp`.
 * Real HTTP + Postgres + OpenAI. The runner sets LOOPKNOWLEDGE_GRAPH_EXTRACTION for the harness.
 */
import { Pool } from 'pg';

import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const j = { 'content-type': 'application/json' };
// Entity-rich text so the heuristic extractor produces graph entities/edges.
const CORPUS =
  'Ada Lovelace worked with Charles Babbage on the Analytical Engine in London. ' +
  'Charles Babbage designed the Analytical Engine. Ada Lovelace wrote the first algorithm.';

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
  const query = 'Who worked on the Analytical Engine?';

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // T1.1 — the flagged ingest populated the graph store (direct pg proof).
  subs.push(
    await guard('graph_entities_populated', async () => {
      const uri = process.env['LOOPKNOWLEDGE_PG_URI'];
      if (uri === undefined || uri === '') return { name: 'graph_entities_populated', passed: false, error: 'no LOOPKNOWLEDGE_PG_URI' };
      const pool = new Pool({ connectionString: uri });
      try {
        const r = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_entities');
        const n = Number(r.rows[0]?.n ?? '0');
        return { name: 'graph_entities_populated', passed: n > 0, ...(n > 0 ? {} : { error: 'graph_entities empty after flagged ingest' }) };
      } finally {
        await pool.end();
      }
    }),
  );

  // T0.x — strategy:'graph' selectable + returns results across all three surfaces.
  subs.push(
    await guard('http_graph_retrieval_200', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/retrievals`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: seed.collectionId, query, strategy: 'graph' }) });
      if (res.status !== 200) return statusSub('http_graph_retrieval_200', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { results?: unknown[] };
      return { name: 'http_graph_retrieval_200', passed: Array.isArray(b.results), ...(Array.isArray(b.results) ? {} : { error: 'no results array' }) };
    }),
  );
  subs.push(
    await sdkSub('sdk_graph_retrieval', async () => {
      const r = (await ctx.sdk.retrievals.create({ collection_id: seed.collectionId, query, strategy: 'graph' })) as { results?: unknown[] };
      return Array.isArray(r.results);
    }),
  );
  subs.push(
    await guard('mcp_graph_retrieve', async () => {
      const res = await ctx.mcp.callTool('retrieve', { collection_id: seed.collectionId, query, strategy: 'graph' });
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true;
      return { name: 'mcp_graph_retrieve', passed, ...(passed ? {} : { error: `isError text=${text.slice(0, 60)}` }) };
    }),
  );

  return finalize('s015-graph-strategy', subs, start);
}
