/**
 * ROADMAP-v5.md M3 (s017) — `strategy:'global'` global-sensemaking end-to-end + the GQSR signal.
 * Seeds a corpus, asks an AGGREGATIVE (corpus-level) question via `strategy:'global'` across HTTP +
 * SDK + MCP, and reports the north-star GQSR counts: 1 global query; ACCEPTED iff the answer is
 * non-empty AND `graph_communities` are populated for the collection (the global path had data — not
 * a vector fallback). Real HTTP + Postgres + OpenAI; the runner builds M0 communities + M1 reports.
 *
 * HONEST: given M2's NO-GO (the heuristic extractor forms no communities over this corpus), the
 * `graph_communities_populated` accept-check legitimately FAILS today → global_accepted = 0 → GQSR = 0.
 * The answer itself is non-empty (global fail-closes to vector), so accepting it would be dogfood
 * theatre — the accept signal deliberately requires the GLOBAL path to have data. GQSR moves only
 * when global-sensemaking actually works (M2 reopen: LLM extraction / entity-rich corpus).
 */
import { Pool } from 'pg';

import type { ScenarioResult } from '../../_helpers/evidence.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const j = { 'content-type': 'application/json' };
// Entity-rich thematic corpus: recurring entities across sentences give M0 a chance to form a
// community (whether it does is the honest question M2's gate already answered NO on this shape).
const CORPUS =
  'The Marine Lab studied coral reefs near Poseidon Bay. Coral reefs at Poseidon Bay showed decline. ' +
  'The Marine Lab linked the reef decline to warming currents. Warming currents near Poseidon Bay recur each season. ' +
  'The Marine Lab published findings on coral reefs and warming currents.';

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
  const question = 'What are the overarching themes across all of these documents?';

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // The GLOBAL-path accept signal + the chunk denominator: query PG once for both.
  let communitiesPopulated = false;
  let chunksIngested = 0;
  subs.push(
    await guard('graph_communities_populated', async () => {
      const uri = process.env['LOOPKNOWLEDGE_PG_URI'];
      if (uri === undefined || uri === '') return { name: 'graph_communities_populated', passed: false, error: 'no LOOPKNOWLEDGE_PG_URI' };
      const pool = new Pool({ connectionString: uri });
      try {
        const com = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_communities WHERE collection_id = $1', [seed.collectionId]);
        const chk = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM chunks WHERE collection_id = $1', [seed.collectionId]);
        communitiesPopulated = Number(com.rows[0]?.n ?? '0') > 0;
        chunksIngested = Number(chk.rows[0]?.n ?? '0');
        // Honest: this legitimately FAILS today (M2 NO-GO). Recorded, WARN-only — the GQSR reads 0.
        return { name: 'graph_communities_populated', passed: communitiesPopulated, ...(communitiesPopulated ? {} : { error: `no communities for collection (M2 NO-GO: heuristic extractor forms none over this corpus)` }) };
      } finally {
        await pool.end();
      }
    }),
  );

  // strategy:'global' end-to-end across all three surfaces. The answer is non-empty (global
  // fail-closes to vector); ACCEPTANCE additionally requires communitiesPopulated (above).
  let httpAnswerNonEmpty = false;
  subs.push(
    await guard('http_global_answer_nonempty', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/answers`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: seed.collectionId, question, strategy: 'global' }) });
      if (res.status !== 200) return statusSub('http_global_answer_nonempty', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { answer?: unknown };
      httpAnswerNonEmpty = typeof b.answer === 'string' && b.answer.length > 0;
      return { name: 'http_global_answer_nonempty', passed: httpAnswerNonEmpty, ...(httpAnswerNonEmpty ? {} : { error: 'no answer string' }) };
    }),
  );
  subs.push(
    await sdkSub('sdk_global_answer_nonempty', async () => {
      const a = (await ctx.sdk.answers.create({ collection_id: seed.collectionId, question, strategy: 'global' })) as { answer?: unknown };
      return typeof a.answer === 'string' && a.answer.length > 0;
    }),
  );
  subs.push(
    await guard('mcp_global_ask', async () => {
      const res = await ctx.mcp.callTool('ask', { collection_id: seed.collectionId, question, strategy: 'global' });
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      const passed = res.isError !== true;
      return { name: 'mcp_global_ask', passed, ...(passed ? {} : { error: `isError text=${text.slice(0, 60)}` }) };
    }),
  );

  // GQSR: 1 global query; ACCEPTED iff the global path had data (communities) AND the answer was
  // non-empty. This reads 0 today (honest, M2 NO-GO) and moves when global-sensemaking works.
  const globalAccepted = communitiesPopulated && httpAnswerNonEmpty ? 1 : 0;
  return {
    ...finalize('s017-global-sensemaking', subs, start),
    global_queries: 1,
    global_accepted: globalAccepted,
    chunks_ingested: chunksIngested,
  };
}
