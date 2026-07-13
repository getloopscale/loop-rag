/**
 * ROADMAP-dogfood v7 (s019) — router observability end-to-end over real HTTP + Postgres + OpenAI.
 * Dogfoods the v7 features that shipped via the eval-harness but had NO dogfood scenario:
 *  (M5) the retriever `graph`/`global` → vector fallback METERING — an explicit `strategy:'global'`
 *       answer on a collection with no community reports falls back to vector; the fallback is metered
 *       on the analytics `fallback_rate` (flag-independent — the dispatcher-level fallback + M5 sink).
 *  (M5) the per-response `router` DECISION TRACE — with the query router ON (strategy OMITTED), the
 *       `/v1/answers` response carries a privacy-clean `router` block `{ class, strategy, fell_back }`.
 *       Requires `LOOPKNOWLEDGE_QUERY_ROUTER=on` (the router's production posture); the runner exports it.
 *  (M5/M6/M7) the three `/v1/analytics` router COUNTERS — `class_volume`, `fallback_rate`,
 *       `auto_global_success_rate` — present + typed on the live aggregate (flag-independent).
 * Real HTTP + Postgres + OpenAI. Privacy-clean: the trace never carries the raw query.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const j = { 'content-type': 'application/json' };
const CORPUS =
  'Alan Turing designed the Bombe at Bletchley Park. John von Neumann described the EDVAC ' +
  'stored-program architecture. Grace Hopper built the first compiler. These pioneers shaped computing.';

interface RouterCounters {
  class_volume?: Record<string, number>;
  fallback_rate?: number;
  auto_global_success_rate?: number;
}
interface AnalyticsBody {
  router?: RouterCounters;
}

async function getAnalytics(ctx: ScenarioContext): Promise<{ status: number; body: AnalyticsBody }> {
  const res = await ctx.fetch(`${ctx.baseUrl}/v1/analytics`, { method: 'GET' });
  const body = (await res.json().catch(() => ({}))) as AnalyticsBody;
  return { status: res.status, body };
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // (1) The three router counters are present + typed on the live aggregate (flag-independent).
  subs.push(
    await guard('analytics_router_counters_present', async () => {
      const { status, body } = await getAnalytics(ctx);
      if (status !== 200) return statusSub('analytics_router_counters_present', status, 200);
      const r = body.router;
      const ok =
        r !== undefined &&
        typeof r.class_volume === 'object' && r.class_volume !== null &&
        typeof r.fallback_rate === 'number' && r.fallback_rate >= 0 && r.fallback_rate <= 1 &&
        typeof r.auto_global_success_rate === 'number' && r.auto_global_success_rate >= 0 && r.auto_global_success_rate <= 1;
      return { name: 'analytics_router_counters_present', passed: ok, ...(ok ? {} : { error: `router counters missing/ill-typed: ${JSON.stringify(r)}` }) };
    }),
  );

  // (2) An explicit strategy:'global' answer on a collection with no community reports falls back to
  // vector (non-empty grounded answer) AND the fallback is metered → analytics fallback_rate > 0.
  subs.push(
    await guard('retriever_fallback_metered', async () => {
      const ans = await ctx.fetch(`${ctx.baseUrl}/v1/answers`, {
        method: 'POST', headers: j,
        body: JSON.stringify({ collection_id: seed.collectionId, question: 'What did these pioneers build?', strategy: 'global' }),
      });
      if (ans.status !== 200) return statusSub('retriever_fallback_metered', ans.status, 200);
      const ab = (await ans.json().catch(() => ({}))) as { answer?: unknown };
      if (!(typeof ab.answer === 'string' && ab.answer.length > 0)) {
        return { name: 'retriever_fallback_metered', passed: false, error: 'global answer empty (fallback should still ground via vector)' };
      }
      const { status, body } = await getAnalytics(ctx);
      if (status !== 200) return statusSub('retriever_fallback_metered', status, 200);
      const rate = body.router?.fallback_rate ?? 0;
      const ok = rate > 0;
      return { name: 'retriever_fallback_metered', passed: ok, ...(ok ? {} : { error: `fallback not metered: fallback_rate=${rate} (expected >0 after a global→vector fallback)` }) };
    }),
  );

  // (3) The per-response router DECISION TRACE (router ON + strategy OMITTED). Privacy-clean:
  // the `router` block carries the class/strategy/fell_back, NEVER the raw query. Requires
  // LOOPKNOWLEDGE_QUERY_ROUTER=on (the runner exports it). If absent, the router is not enabled.
  subs.push(
    await guard('router_decision_trace_on_response', async () => {
      const question = 'What are the overarching themes connecting these computing pioneers?';
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/answers`, {
        method: 'POST', headers: j,
        body: JSON.stringify({ collection_id: seed.collectionId, question }), // strategy OMITTED → router selects
      });
      if (res.status !== 200) return statusSub('router_decision_trace_on_response', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { router?: { class?: unknown; strategy?: unknown; fell_back?: unknown }; answer?: unknown };
      if (b.router === undefined) {
        return { name: 'router_decision_trace_on_response', passed: false, error: 'no `router` block on the response — is LOOPKNOWLEDGE_QUERY_ROUTER=on? (the runner must export it to dogfood the router)' };
      }
      const rt = b.router;
      const shapeOk = typeof rt.class === 'string' && typeof rt.strategy === 'string' && typeof rt.fell_back === 'boolean';
      // Privacy: the serialized trace must not contain the raw question text.
      const privacyOk = !JSON.stringify(rt).includes('overarching themes');
      const ok = shapeOk && privacyOk;
      return { name: 'router_decision_trace_on_response', passed: ok, ...(ok ? {} : { error: `trace shape/privacy: shape=${shapeOk} privacy=${privacyOk} block=${JSON.stringify(rt)}` }) };
    }),
  );

  return finalize('s019-router-observability', subs, start);
}
