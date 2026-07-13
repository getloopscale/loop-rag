/**
 * ROADMAP-v6.md M3 (s018) — global-sensemaking over the REAL entity-rich corpus with the LLM
 * extractor. Seeds the ~8-document computing-pioneers corpus (real recurring entities — Turing,
 * von Neumann, ENIAC, EDVAC, Bletchley Park, Manchester Baby, Hopper, Shannon, IBM) into ONE
 * collection with `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1`, asks an AGGREGATIVE question via
 * `strategy:'global'` across HTTP + SDK + MCP, and reports the north-star GQSR: 1 global query;
 * ACCEPTED iff a `strategy:'global'` RETRIEVAL provably returned a `metadata.community_id`-tagged
 * community report (NOT a vector fallback) AND the answer is non-empty. Real HTTP + Postgres + OpenAI.
 *
 * HONEST framing (Rule 3): unlike s017's synthetic corpus, this is the REAL non-degenerate corpus M4's
 * gate measures. Whether GQSR reads 1 or 0 is the genuine signal — if the LLM extractor + community
 * detection form a community over real recurring entities, global retrieves its report → GQSR=1; if
 * not, the provably-non-fallback accept legitimately reads 0 (a valid NO-GO input for M4). The corpus
 * is representative, not rigged to force a GO.
 */
import { Pool } from 'pg';

import type { ScenarioResult } from '../../_helpers/evidence.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';

const j = { 'content-type': 'application/json' };

// The real corpus (mirrors packages/core/eval/datasets/graphrag-v6-real-corpus.json — the canonical
// copy for M4's gate; inlined here so this live smoke is self-contained). Real recurring entities.
const CORPUS_DOCS: readonly string[] = [
  'Alan Turing joined the Government Code and Cypher School at Bletchley Park in 1939. At Bletchley Park, Turing designed the Bombe that helped break the German Enigma cipher. Turing worked alongside Gordon Welchman at Bletchley Park.',
  'Alan Turing published a 1936 paper introducing the Turing machine, an abstract model of computation. Alonzo Church reached a related result with the lambda calculus, and the Church-Turing thesis argued these models capture what is computable. Kurt Godel had shaped this landscape.',
  'The ENIAC was built at the University of Pennsylvania by John Mauchly and J. Presper Eckert, completed in 1945. John von Neumann became a consultant to the ENIAC project. Mauchly and Eckert later built the UNIVAC, a successor to ENIAC.',
  'In 1945 John von Neumann wrote the First Draft of a Report on the EDVAC. The EDVAC report described a stored-program computer, the von Neumann architecture, influencing the UNIVAC and the Manchester machines. Eckert and Mauchly had discussed stored-program ideas on the ENIAC project.',
  'At the University of Manchester, Frederic Williams and Tom Kilburn built the Manchester Baby, which ran its first stored program in 1948 using the Williams tube. Alan Turing joined the University of Manchester and worked on software for the Manchester machines, connecting Bletchley Park to the stored-program era von Neumann described.',
  'Grace Hopper worked on the Harvard Mark I built with IBM support, then on the UNIVAC for the Eckert-Mauchly company, where Grace Hopper developed the first compiler. Hopper’s compiler work led toward COBOL and made the UNIVAC easier to program.',
  'Claude Shannon published a 1948 paper founding information hypothesis, measuring information in bits. Shannon had shown Boolean algebra describes switching circuits, underpinning digital computers including ENIAC and the Manchester Baby. Shannon and von Neumann both studied the limits of computation.',
  'IBM grew into a computing company and supported the Harvard Mark I on which Grace Hopper worked. IBM competed with the Eckert-Mauchly UNIVAC line. Their ideas traced back to von Neumann’s EDVAC architecture and to foundations laid by Alan Turing and Claude Shannon.',
];

async function seedCorpus(ctx: ScenarioContext): Promise<{ collectionId: string; ready: number }> {
  const nonce = `${Date.now()}`;
  const cRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, { method: 'POST', headers: j, body: JSON.stringify({ name: `s018-real-${nonce}` }) });
  const collectionId = ((await cRes.json().catch(() => ({}))) as { id?: string }).id ?? '';
  const docIds: string[] = [];
  for (let i = 0; i < CORPUS_DOCS.length; i++) {
    const dRes = await ctx.fetch(`${ctx.baseUrl}/v1/documents/raw`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: collectionId, content: CORPUS_DOCS[i], name: `real-doc-${i}-${nonce}` }) });
    const id = ((await dRes.json().catch(() => ({}))) as { id?: string }).id ?? '';
    if (id !== '') docIds.push(id);
  }
  // Wait for all documents to reach ready (LLM extraction + community build take time). 180s (was
  // 120s): 8 heavy LLM-extraction docs behind the shared full-catalog ingest backlog need headroom
  // even with the runner's now-concurrent worker; 120s left 5/8 ready under aggregate load.
  const deadline = Date.now() + 180_000;
  let ready = 0;
  while (Date.now() < deadline) {
    ready = 0;
    for (const id of docIds) {
      const gRes = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}`);
      const status = ((await gRes.json().catch(() => ({}))) as { status?: string }).status ?? '';
      if (status === 'ready') ready += 1;
    }
    if (ready === docIds.length) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { collectionId, ready };
}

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
  const question = 'What are the overarching themes connecting the early pioneers of computing described here?';

  const seed = await seedCorpus(ctx);
  subs.push({ name: 'corpus_seeded_ready', passed: seed.ready === CORPUS_DOCS.length, ...(seed.ready === CORPUS_DOCS.length ? {} : { error: `only ${seed.ready}/${CORPUS_DOCS.length} docs ready` }) });

  // Informative: did communities form over the real corpus? + the chunk denominator.
  let chunksIngested = 0;
  subs.push(
    await guard('graph_communities_populated', async () => {
      const uri = process.env['LOOPKNOWLEDGE_PG_URI'];
      if (uri === undefined || uri === '') return { name: 'graph_communities_populated', passed: false, error: 'no LOOPKNOWLEDGE_PG_URI' };
      const pool = new Pool({ connectionString: uri });
      try {
        const com = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_communities WHERE collection_id = $1', [seed.collectionId]);
        const chk = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM chunks WHERE collection_id = $1', [seed.collectionId]);
        const populated = Number(com.rows[0]?.n ?? '0') > 0;
        chunksIngested = Number(chk.rows[0]?.n ?? '0');
        return { name: 'graph_communities_populated', passed: populated, ...(populated ? {} : { error: 'no communities formed over the real corpus (a valid NO-GO input for M4)' }) };
      } finally {
        await pool.end();
      }
    }),
  );

  // PROVE the global path (not a vector fallback): a strategy:'global' retrieval must return a
  // community-report chunk (tagged metadata.community_id). Provably-non-fallback (reuse v5 M3).
  let globalRetrievalReturnsReports = false;
  subs.push(
    await guard('global_retrieval_returns_community_reports', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/retrievals`, { method: 'POST', headers: j, body: JSON.stringify({ collection_id: seed.collectionId, query: question, strategy: 'global', top_k: 5 }) });
      if (res.status !== 200) return statusSub('global_retrieval_returns_community_reports', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { results?: { metadata?: { community_id?: unknown } }[] };
      globalRetrievalReturnsReports = Array.isArray(b.results) && b.results.some((r) => typeof r.metadata?.community_id === 'string');
      return { name: 'global_retrieval_returns_community_reports', passed: globalRetrievalReturnsReports, ...(globalRetrievalReturnsReports ? {} : { error: 'no result carried metadata.community_id — global fell back to vector' }) };
    }),
  );

  // strategy:'global' end-to-end across all three surfaces.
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

  // GQSR: 1 global query; ACCEPTED iff the global retrieval PROVABLY returned reports AND the answer
  // was non-empty (provably-non-fallback — reuse v5 M3, never the weaker "communities exist" proxy).
  const globalAccepted = globalRetrievalReturnsReports && httpAnswerNonEmpty ? 1 : 0;
  return {
    ...finalize('s018-real-global-sensemaking', subs, start),
    global_queries: 1,
    global_accepted: globalAccepted,
    chunks_ingested: chunksIngested,
  };
}
