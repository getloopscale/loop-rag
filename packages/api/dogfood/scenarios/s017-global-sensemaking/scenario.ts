/**
 * ROADMAP-v5.md M3 (s017) — `strategy:'global'` global-sensemaking end-to-end + the GQSR signal.
 * Seeds an ENTITY-RICH corpus, asks an AGGREGATIVE (corpus-level) question via `strategy:'global'`
 * across HTTP + SDK + MCP, and reports the north-star GQSR counts: 1 global query; ACCEPTED iff a
 * `strategy:'global'` RETRIEVAL provably returned community-report chunks (tagged `metadata.community_id`
 * — NOT a vector fallback) AND the answer is non-empty. Real HTTP + Postgres + OpenAI; the runner
 * builds M0 communities + M1 reports during ingest.
 *
 * HONEST framing: whether GQSR reads 1 or 0 depends on whether the corpus forms communities. On THIS
 * entity-rich corpus (recurring entities across sentences) the heuristic extractor DOES form a
 * community → global retrieves its report → GQSR = 1. On a corpus of single-sentence THEMATIC prose
 * with no entities (the M2 stage-1 corpus that gave the M2 NO-GO) no community forms → the retrieval
 * falls back to vector → the accept signal legitimately reads 0. The accept signal deliberately
 * requires the GLOBAL path to be PROVEN (a report chunk with `community_id`), so a vector fallback is
 * never counted as a global answer (no dogfood theatre).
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
        // Informative, WARN-only. On this entity-rich corpus a community forms → this PASSES. On the M2
        // stage-1 thematic-prose corpus (no entities) none forms → it reads false. Not the accept criterion.
        return { name: 'graph_communities_populated', passed: communitiesPopulated, ...(communitiesPopulated ? {} : { error: `no communities for collection (entity-poor corpus: heuristic extractor formed none — global would fall back to vector)` }) };
      } finally {
        await pool.end();
      }
    }),
  );

  // PROVE the global path was actually used (not a silent vector fallback): a `strategy:'global'`
  // RETRIEVAL must return ≥1 community-report chunk (the global retriever tags every report chunk
  // with `metadata.community_id`; a vector fallback would return raw chunks WITHOUT it). This is the
  // provably-non-fallback accept signal (plan D2) — stronger than "communities merely exist".
  let globalRetrievalReturnsReports = false;
  subs.push(
    await guard('global_retrieval_returns_community_reports', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/retrievals`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: seed.collectionId, query: question, strategy: 'global', top_k: 5 }) });
      if (res.status !== 200) return statusSub('global_retrieval_returns_community_reports', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { results?: { metadata?: { community_id?: unknown } }[] };
      globalRetrievalReturnsReports = Array.isArray(b.results) && b.results.some((r) => typeof r.metadata?.community_id === 'string');
      return { name: 'global_retrieval_returns_community_reports', passed: globalRetrievalReturnsReports, ...(globalRetrievalReturnsReports ? {} : { error: 'no result carried metadata.community_id — global fell back to vector (not a global answer)' }) };
    }),
  );

  // strategy:'global' end-to-end across all three surfaces. The answer is non-empty (global
  // fail-closes to vector); ACCEPTANCE requires the global path was PROVEN above (not a fallback).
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

  // GQSR: 1 global query; ACCEPTED iff the `strategy:'global'` retrieval PROVABLY returned community
  // reports (not a vector fallback) AND the answer was non-empty. `communitiesPopulated` alone is not
  // enough (a query whose cosine misses would fall back to vector even with communities present).
  const globalAccepted = globalRetrievalReturnsReports && httpAnswerNonEmpty ? 1 : 0;
  void communitiesPopulated; // retained as an informative sub-case; not the accept criterion
  return {
    ...finalize('s017-global-sensemaking', subs, start),
    global_queries: 1,
    global_accepted: globalAccepted,
    chunks_ingested: chunksIngested,
  };
}
