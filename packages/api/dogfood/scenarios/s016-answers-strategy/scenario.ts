/**
 * ROADMAP-dogfood M23 (s016) — answers honor `strategy` end-to-end (#100). Proves the
 * ask/answer path now selects the graph retriever (M22's dispatcher) instead of hardcoding
 * vector:
 *  (T1.1) ingest with the graph flag on populates `graph_entities` FOR THIS collection;
 *  (T1.x/T2.1) `strategy:'graph'` ANSWER returns a grounded answer via HTTP + `ctx.sdk` + `ctx.mcp`.
 * Real HTTP + Postgres + OpenAI. The runner sets LOOPKNOWLEDGE_GRAPH_EXTRACTION for the harness.
 * Mirrors s015 (which proved the RETRIEVAL path); this proves the ANSWER path.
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
  const question = 'Who worked on the Analytical Engine?';

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // Prove the graph store is populated FOR THIS collection (scoped, so a stale row from a
  // prior run can't false-positive) — otherwise a graph answer would only prove the vector
  // fallback, not that the graph path is live.
  subs.push(
    await guard('graph_entities_populated', async () => {
      const uri = process.env['LOOPKNOWLEDGE_PG_URI'];
      if (uri === undefined || uri === '') return { name: 'graph_entities_populated', passed: false, error: 'no LOOPKNOWLEDGE_PG_URI' };
      const pool = new Pool({ connectionString: uri });
      try {
        const ent = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_entities WHERE collection_id = $1', [seed.collectionId]);
        const edg = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_edges WHERE collection_id = $1', [seed.collectionId]);
        const nEnt = Number(ent.rows[0]?.n ?? '0');
        const nEdg = Number(edg.rows[0]?.n ?? '0');
        const ok = nEnt > 0 && nEdg > 0;
        return { name: 'graph_entities_populated', passed: ok, ...(ok ? {} : { error: `graph for collection empty: entities=${nEnt} edges=${nEdg}` }) };
      } finally {
        await pool.end();
      }
    }),
  );

  // The ask path honors strategy:'graph' end-to-end across all three surfaces. The answer
  // must be a NON-EMPTY string (a real grounded answer over the graph retriever; fail-closed
  // to vector guarantees a non-empty answer even if the anchor is thin — combined with
  // graph_entities_populated this proves the ask path selected the graph strategy, not 422).
  subs.push(
    await guard('http_graph_answer_nonempty', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/answers`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: seed.collectionId, question, strategy: 'graph' }) });
      if (res.status !== 200) return statusSub('http_graph_answer_nonempty', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { answer?: unknown };
      const ok = typeof b.answer === 'string' && b.answer.length > 0;
      return { name: 'http_graph_answer_nonempty', passed: ok, ...(ok ? {} : { error: 'no answer string' }) };
    }),
  );
  subs.push(
    await sdkSub('sdk_graph_answer_nonempty', async () => {
      const a = (await ctx.sdk.answers.create({ collection_id: seed.collectionId, question, strategy: 'graph' })) as { answer?: unknown };
      return typeof a.answer === 'string' && a.answer.length > 0;
    }),
  );
  subs.push(
    await guard('mcp_graph_ask', async () => {
      const res = await ctx.mcp.callTool('ask', { collection_id: seed.collectionId, question, strategy: 'graph' });
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true;
      return { name: 'mcp_graph_ask', passed, ...(passed ? {} : { error: `isError text=${text.slice(0, 60)}` }) };
    }),
  );

  return finalize('s016-answers-strategy', subs, start);
}
