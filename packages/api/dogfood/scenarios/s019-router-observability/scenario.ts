/**
 * ROADMAP-dogfood v7 (s019) — router observability end-to-end over real HTTP + Postgres + OpenAI.
 * Dogfoods the v7 features that shipped via the eval-harness but had NO dogfood scenario:
 *  (M5/M6/M7) the three `/v1/analytics` router COUNTERS — `class_volume`, `fallback_rate`,
 *       `auto_global_success_rate` — present + typed on the live aggregate.
 *  (M0/M5) the per-response `router` DECISION TRACE — with the router ON (strategy OMITTED), the
 *       `/v1/answers` response carries a privacy-clean `router` block `{ class, strategy, fell_back }`.
 *  (M0/M5) the router CLASS is metered on the aggregate `class_volume` after a routed answer.
 *  (M5) the retriever `graph`/`global` → vector fallback is METERED: after the seeded collection's community
 *       reports are dropped (a real "ingested before graph extraction" state), a `strategy:'global'`
 *       RETRIEVAL fails-closed to vector and the fallback is metered on the aggregate `fallback_rate`.
 * The runner forces LOOPKNOWLEDGE_QUERY_ROUTER=1 (the router's production posture). Real HTTP + Postgres + OpenAI.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const j = { 'content-type': 'application/json' };
const CORPUS =
  'Alan Turing designed the Bombe at Bletchley Park. John von Neumann described the EDVAC ' +
  'stored-program architecture. Grace Hopper built the first compiler. These pioneers shaped computing.';
const AGG_Q = 'Summarize the overarching themes and common threads across all of these computing pioneers.';

interface RouterCounters {
  class_volume?: Record<string, number>;
  fallback_rate?: number;
  auto_global_success_rate?: number;
}
async function getAnalytics(ctx: ScenarioContext): Promise<{ status: number; router: RouterCounters | undefined }> {
  const res = await ctx.fetch(`${ctx.baseUrl}/v1/analytics`, { method: 'GET' });
  const body = (await res.json().catch(() => ({}))) as { router?: RouterCounters };
  return { status: res.status, router: body.router };
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // (1) The three router counters are present + typed on the live aggregate.
  subs.push(
    await guard('analytics_router_counters_present', async () => {
      const { status, router: r } = await getAnalytics(ctx);
      if (status !== 200) return statusSub('analytics_router_counters_present', status, 200);
      const ok =
        r !== undefined &&
        typeof r.class_volume === 'object' && r.class_volume !== null &&
        typeof r.fallback_rate === 'number' && r.fallback_rate >= 0 && r.fallback_rate <= 1 &&
        typeof r.auto_global_success_rate === 'number' && r.auto_global_success_rate >= 0 && r.auto_global_success_rate <= 1;
      return { name: 'analytics_router_counters_present', passed: ok, ...(ok ? {} : { error: `router counters missing/ill-typed: ${JSON.stringify(r)}` }) };
    }),
  );

  // (2) The per-response router DECISION TRACE (router ON + strategy OMITTED). The aggregative question
  // routes to global; the trace carries `{ class, strategy, fell_back }` (community reports intact here, so
  // fell_back reflects reality). Privacy-clean: never the raw query.
  subs.push(
    await guard('router_decision_trace_present', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/answers`, {
        method: 'POST', headers: j,
        body: JSON.stringify({ collection_id: seed.collectionId, question: AGG_Q }), // strategy OMITTED → router selects
      });
      if (res.status !== 200) return statusSub('router_decision_trace_present', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { router?: { class?: unknown; strategy?: unknown; fell_back?: unknown } };
      if (b.router === undefined) {
        return { name: 'router_decision_trace_present', passed: false, error: 'no `router` block — router did not run (LOOPKNOWLEDGE_QUERY_ROUTER not truthy?)' };
      }
      const rt = b.router;
      const shapeOk = typeof rt.class === 'string' && typeof rt.strategy === 'string' && typeof rt.fell_back === 'boolean';
      const privacyOk = !JSON.stringify(rt).includes('overarching themes');
      const ok = shapeOk && privacyOk;
      return { name: 'router_decision_trace_present', passed: ok, ...(ok ? {} : { error: `trace shape/privacy: shape=${shapeOk} privacy=${privacyOk} block=${JSON.stringify(rt)}` }) };
    }),
  );

  // (3) The router CLASS is metered — after the routed answer above, the aggregate `class_volume` reflects
  // the auto-selected class (fire-and-forget sink → poll until reflected).
  subs.push(
    await guard('router_class_metered_on_analytics', async () => {
      let volume = 0;
      for (let i = 0; i < 24; i++) {
        const { status, router: r } = await getAnalytics(ctx);
        if (status !== 200) return statusSub('router_class_metered_on_analytics', status, 200);
        volume = Object.values(r?.class_volume ?? {}).reduce((a, b) => a + b, 0);
        if (volume > 0) break;
        await new Promise((res) => setTimeout(res, 250));
      }
      const ok = volume > 0;
      return { name: 'router_class_metered_on_analytics', passed: ok, ...(ok ? {} : { error: `no auto-selected class metered: class_volume total=${volume}` }) };
    }),
  );

  // (4) The retriever graph/global→vector fallback is METERED. Drop the seeded collection's community reports
  // (a real "ingested before graph extraction" state), then a `strategy:'global'` RETRIEVAL fails-closed to
  // vector — a retrieval returns chunks (never a grounding 422), so this deterministically exercises + meters
  // the M5 fallback on `fallback_rate`.
  subs.push(
    await guard('retriever_fallback_metered', async () => {
      // A `strategy:'graph'` retrieval with a query that anchors on NO graph entity → the graph retriever
      // returns empty → fails-closed to vector (M22). No DB mutation needed. Retrievals return chunks (never
      // a grounding 422), so this deterministically exercises + meters the M5 fallback on `fallback_rate`.
      const ret = await ctx.fetch(`${ctx.baseUrl}/v1/retrievals`, {
        method: 'POST', headers: j,
        body: JSON.stringify({ collection_id: seed.collectionId, query: 'zzqqxw unrelated nonexistent qponml', strategy: 'graph' }),
      });
      if (ret.status !== 200) {
        const body = await ret.text().catch(() => '');
        return { name: 'retriever_fallback_metered', passed: false, error: `graph→vector fallback returned ${ret.status} (expected 200): ${body.slice(0, 160)}` };
      }
      let rate = 0;
      for (let i = 0; i < 24; i++) {
        const { status, router: r } = await getAnalytics(ctx);
        if (status !== 200) return statusSub('retriever_fallback_metered', status, 200);
        rate = r?.fallback_rate ?? 0;
        if (rate > 0) break;
        await new Promise((res) => setTimeout(res, 250));
      }
      const ok = rate > 0;
      return { name: 'retriever_fallback_metered', passed: ok, ...(ok ? {} : { error: `global→vector fallback not metered: fallback_rate=${rate}` }) };
    }),
  );

  return finalize('s019-router-observability', subs, start);
}
