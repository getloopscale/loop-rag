/**
 * ROADMAP-dogfood DF1 (s004) — grounded answers over real HTTP + Postgres + OpenAI.
 * Seeds a real corpus, then drives POST /v1/answers and POST /v1/answers/stream.
 * Negative contract (deterministic): missing collection_id → 422, empty question → 400,
 * unknown collection → 404. Happy path (conditional on `ready` + real LLM): an answer over the
 * seeded corpus returns 200 with an `answer` string; the streaming endpoint returns 200.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const post = (ctx: ScenarioContext, path: string, body: unknown): Promise<Response> =>
  ctx.fetch(`${ctx.baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  const seed = await seedReadyDoc(ctx, 'The capital of France is Paris. Paris is on the Seine river.');
  subs.push({ name: 'seed_ready_for_answer', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // negative contract — deterministic, no LLM
  subs.push(await guard('answer_missing_collection_422', async () => statusSub('answer_missing_collection_422', (await post(ctx, '/v1/answers', { question: 'capital?' })).status, 422)));
  subs.push(await guard('answer_empty_question_400', async () => statusSub('answer_empty_question_400', (await post(ctx, '/v1/answers', { collection_id: seed.collectionId, question: '  ' })).status, 400)));
  subs.push(await guard('answer_unknown_collection_404', async () => statusSub('answer_unknown_collection_404', (await post(ctx, '/v1/answers', { collection_id: 'col_does_not_exist', question: 'capital?' })).status, 404)));

  // happy path — only when the corpus reached ready (needs OpenAI)
  if (seed.ready) {
    subs.push(
      await guard('answer_over_corpus_200', async () => {
        const res = await post(ctx, '/v1/answers', { collection_id: seed.collectionId, question: 'What is the capital of France?' });
        if (res.status !== 200) return statusSub('answer_over_corpus_200', res.status, 200);
        const b = (await res.json().catch(() => ({}))) as { answer?: unknown };
        return { name: 'answer_over_corpus_200', passed: typeof b.answer === 'string', ...(typeof b.answer === 'string' ? {} : { error: 'no answer string' }) };
      }),
    );
    subs.push(await guard('answer_stream_200', async () => statusSub('answer_stream_200', (await post(ctx, '/v1/answers/stream', { collection_id: seed.collectionId, question: 'What is the capital of France?' })).status, 200)));
  }

  return finalize('s004-answers', subs, start);
}
