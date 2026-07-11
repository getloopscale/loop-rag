/**
 * ROADMAP-dogfood DF1 (s003) — retrievals over real HTTP + Postgres + OpenAI embeddings.
 * Seeds a real corpus (createRaw + poll → ready), then drives POST /v1/retrievals.
 * Negative contract (deterministic, no LLM): missing collection_id → 422, empty query → 400,
 * unknown collection → 404. Happy path (conditional on the seed reaching `ready`): a query over
 * the seeded corpus returns 200 with a results array.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const post = (ctx: ScenarioContext, body: unknown): Promise<Response> =>
  ctx.fetch(`${ctx.baseUrl}/v1/retrievals`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  const seed = await seedReadyDoc(ctx, 'The capital of France is Paris. Berlin is the capital of Germany.');
  subs.push({ name: 'seed_ready_for_retrieval', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // negative contract — deterministic, no embeddings needed
  subs.push(await guard('retrieval_missing_collection_422', async () => statusSub('retrieval_missing_collection_422', (await post(ctx, { query: 'paris' })).status, 422)));
  subs.push(await guard('retrieval_empty_query_400', async () => statusSub('retrieval_empty_query_400', (await post(ctx, { collection_id: seed.collectionId, query: '   ' })).status, 400)));
  subs.push(await guard('retrieval_unknown_collection_404', async () => statusSub('retrieval_unknown_collection_404', (await post(ctx, { collection_id: 'col_does_not_exist', query: 'paris' })).status, 404)));

  // happy path — only assert when the corpus actually reached ready (needs OpenAI)
  if (seed.ready) {
    subs.push(
      await guard('retrieval_over_corpus_200', async () => {
        const res = await post(ctx, { collection_id: seed.collectionId, query: 'What is the capital of France?' });
        if (res.status !== 200) return statusSub('retrieval_over_corpus_200', res.status, 200);
        const b = (await res.json().catch(() => ({}))) as { results?: unknown[] };
        return { name: 'retrieval_over_corpus_200', passed: Array.isArray(b.results), ...(Array.isArray(b.results) ? {} : { error: 'no results array' }) };
      }),
    );
  }

  return finalize('s003-retrievals', subs, start);
}
