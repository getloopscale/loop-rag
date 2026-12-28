/**
 * v9-M3 T2.2 — THE GOAL METRIC of milestone M3.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T2.2
 *
 * ── Why this file exists at all ──────────────────────────────────────────────────────
 * T2.1 shipped the breaker with 24 passing tests and ZERO production callers. Every one
 * of those tests would still be green with `cockatiel` installed and completely inert.
 * The milestone's DoD is "it is not enough for the class to exist": until an actual LLM call travels
 * through the circuit, M3 has built a breaker and not used one.
 *
 * So everything below drives real HTTP through the REAL `POST /v1/answers` handler, the
 * REAL answer pipeline, the REAL `createOpenAILlmProvider`, and the REAL `cockatiel`
 * adapter against a REAL Postgres. The single fake is the vendor's HTTP client — which
 * the plan mandates rather than tolerates ("every dependency is exercised through an
 * injected failing implementation, never by calling a real provider — the vendor SDKs
 * are optional dependencies and the calls are metered").
 *
 * ── The load-bearing assertion ───────────────────────────────────────────────────────
 * `expect(providerCall).not.toHaveBeenCalled()` while the circuit is open. The blueprint
 * records that no reference in the ten-project corpus makes it: they all assert the call
 * REJECTS, which a breaker that rejects *after* contacting the provider also satisfies —
 * and that breaker sheds nothing and still burns tokens.
 *
 * ── Time ─────────────────────────────────────────────────────────────────────────────
 * Fake timers are NOT used here (unlike the adapter unit tests): the same process holds
 * live `pg` sockets whose own timers would be advanced along with the breaker's. Instead
 * the circuit is configured with a short cooldown and the test waits it out. No assertion
 * is made on any elapsed duration (`testing.md § 6`); the wait is a precondition, never
 * the thing under test.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import { createOpenAILlmProvider, type OpenAIChatClient } from 'looprag-core/llm-providers';
import { BreakerOpenError } from 'looprag-core/resilience';
import { createVectorRetriever } from 'looprag-core/retrievers';

import { createBreakerRegistry } from '../../../src/server/resilience/breaker-registry.js';
import { createExternalCallRecorder } from '../../../src/server/resilience/external-call-metrics.js';
import { DEFAULT_WORKSPACE_ID } from '../../../src/server/auth/auth-verifier.js';
import { createTestApp as createApp } from '../_helpers/auth.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { seedRetrievalCorpus, type SeededCorpus } from '../_helpers/seed-corpus.js';

/**
 * A circuit tuned so a handful of HTTP requests drive it deterministically.
 *
 * `minimumRps: 0.5` over a 5 s window is a floor of 2.5 observed calls — high enough to
 * still exercise the volume floor, low enough that six requests can trip it. Passing 0
 * would NOT remove the floor: `cockatiel` treats 0 as absent and substitutes a LARGER
 * default (pinned in `breaker-registry.test.ts`).
 */
const FAST_CIRCUIT = {
  threshold: 0.5,
  samplingDurationMs: 5_000,
  minimumRps: 0.5,
  halfOpenAfterMs: 600,
} as const;

/**
 * Upper bound on requests driven while waiting for the circuit to open.
 *
 * The loop stops the moment the state flips rather than running a fixed count: how many
 * failures `SamplingBreaker` needs is a property of the library's window, and hard-coding
 * a number here would either shed early (and fail the 503 assertion) or waste cooldown.
 * The bound only exists so a breaker that never opens fails the test instead of hanging.
 */
const MAX_FAILING_REQUESTS = 12;

/** A cooldown long enough that no probe is admitted mid-assertion. */
const NO_HALF_OPEN_DURING_TEST = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A stand-in for the `openai` SDK client whose behaviour the test flips mid-run.
 * `calls` counts every time the vendor was actually contacted — the number the
 * load-shedding assertions are made against.
 */
function fakeVendorClient(): {
  client: OpenAIChatClient;
  calls: () => number;
  reset: () => void;
  setHealthy: (healthy: boolean) => void;
} {
  let healthy = false;
  let calls = 0;
  const client: OpenAIChatClient = {
    chat: {
      completions: {
        create: (): Promise<unknown> => {
          calls += 1;
          if (!healthy) {
            // A 503 brownout: `classifyExternalFailure` calls this RETRYABLE, so it is
            // the one class that counts toward opening the circuit (ADR D7).
            return Promise.reject(Object.assign(new Error('upstream brownout'), { status: 503 }));
          }
          return Promise.resolve({
            id: 'chatcmpl-recovered',
            choices: [
              {
                finish_reason: 'stop',
                index: 0,
                message: { role: 'assistant', content: 'recovered answer', refusal: null },
              },
            ],
          });
        },
      },
    },
  };
  return {
    client,
    calls: () => calls,
    reset: () => {
      calls = 0;
    },
    setHealthy: (v: boolean) => {
      healthy = v;
    },
  };
}

interface ShedBody {
  error: string;
  provider?: string;
  state?: string;
}

describeIntegration('v9-M3 T2.2 — the OpenAI circuit breaker, end to end', () => {
  setupCleanDb({ beforeEach, afterAll });

  async function boot(registryOver: Record<string, unknown> = {}): Promise<{
    app: ReturnType<typeof createApp>;
    corpus: SeededCorpus;
    vendor: ReturnType<typeof fakeVendorClient>;
    recorder: ReturnType<typeof createExternalCallRecorder>;
    registry: ReturnType<typeof createBreakerRegistry>;
    ask: () => Promise<Response>;
  }> {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const recorder = createExternalCallRecorder();
    const registry = createBreakerRegistry({ ...FAST_CIRCUIT, recorder, isEnabled: () => true, ...registryOver });
    const vendor = fakeVendorClient();
    // The REAL provider, guarded by the REAL registry — only the vendor HTTP client is a
    // double. This is what makes the run a proof rather than a rehearsal.
    const llmProvider = createOpenAILlmProvider({
      apiKey: 'sk-test-not-used',
      client: vendor.client,
      breakers: registry,
    });
    const app = createApp({
      pool,
      embedder,
      retriever,
      llmProvider,
      externalCallRecorder: recorder,
      breakerRegistry: registry,
    });
    // `app.request` is typed `Response | Promise<Response>`; normalise so callers await.
    const ask = async (): Promise<Response> =>
      app.request('/v1/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
      });
    return { app, corpus, vendor, recorder, registry, ask };
  }

  it('test_breaker_opens_then_half_opens_then_closes_for_openai_llm', async () => {
    const { vendor, recorder, registry, ask } = await boot();

    // The key is `(provider, workspace)`; the workspace arrives from the resolved
    // Principal, through `pipeline.answer` → `GenerateOptions.workspaceId` (EC-1).
    const circuit = registry.for('openai', DEFAULT_WORKSPACE_ID);

    // (a) — sustained brownout OPENS the circuit. Stop the instant it flips, so the
    // shed assertions below run well inside the cooldown.
    for (let i = 0; i < MAX_FAILING_REQUESTS && circuit.state !== 'open'; i += 1) {
      const res = await ask();
      // Until the circuit opens, a real provider failure is still a real provider
      // failure: 503, not the 429 that means "shed". The two must stay distinguishable.
      expect(res.status).toBe(503);
    }
    expect(circuit.state).toBe('open');

    // (b) — THE GOAL ASSERTION. While open, the vendor is NOT contacted.
    const callsBeforeShed = vendor.calls();
    // review F-tests-2: baselined BEFORE the shed, so (f) below can assert the DELTA.
    const shedMetricBefore = recorder.snapshot().get('openai:rejected_by_breaker') ?? 0;
    const shedRes = await ask();
    expect(vendor.calls()).toBe(callsBeforeShed);

    // (c) — the route returns a TYPED breaker error, and it is not a 5xx.
    expect(shedRes.status).toBe(429);
    expect(shedRes.status).toBeLessThan(500);
    const shedBody = (await shedRes.json()) as ShedBody;
    expect(shedBody.error).toBe('provider_circuit_open');
    expect(shedBody.provider).toBe('openai');
    expect(shedBody.state).toBe('open');
    // review F-api-5: DERIVED from the circuit's own cooldown, not the literal the
    // handler used to hardcode. A constant here would keep passing after the header
    // stopped agreeing with `LOOPRAG_BREAKER_HALF_OPEN_MS`.
    expect(shedRes.headers.get('retry-after')).toBe(
      String(Math.ceil(FAST_CIRCUIT.halfOpenAfterMs / 1000)),
    );

    // (f) — the runtime metric moved BY EXACTLY ONE for this one shed call.
    //
    // review F-tests-2: this used to be `> 0`, which is an OR across two independent
    // producers — the one-off `onBreak` transition report and the per-shed-call report.
    // Mutant M5 (delete the per-shed-call recording) SURVIVED it with all 39 tests green,
    // because the transition alone kept the counter above zero. A delta of exactly 1 over
    // one shed request kills M5: with it removed the delta is 0.
    expect((recorder.snapshot().get('openai:rejected_by_breaker') ?? 0) - shedMetricBefore).toBe(1);

    // (d) — after the cooldown the circuit admits exactly ONE probe...
    await sleep(FAST_CIRCUIT.halfOpenAfterMs + 120);
    vendor.setHealthy(true);
    vendor.reset();

    const recovered = await ask();
    expect(recovered.status).toBe(200);
    // The probe is the call that chooses the passages. Its success closes the circuit, and the call
    // that writes the answer goes through.
    expect(vendor.calls()).toBe(2);

    // (e) — ...and on probe success the circuit is CLOSED again.
    expect(circuit.state).toBe('closed');
  });

  it('a shed request costs ZERO upstream calls, however many callers arrive', async () => {
    // Load shedding is the whole point: a rejection that still calls upstream sheds
    // nothing. Asserted under concurrency because that is how an open circuit is met in
    // production — many callers at once, not one at a time.
    const { vendor, recorder, registry, ask } = await boot({ halfOpenAfterMs: NO_HALF_OPEN_DURING_TEST });
    const circuit = registry.for('openai', DEFAULT_WORKSPACE_ID);
    for (let i = 0; i < MAX_FAILING_REQUESTS && circuit.state !== 'open'; i += 1) await ask();
    expect(circuit.state).toBe('open');
    vendor.reset();

    const shedMetricBefore = recorder.snapshot().get('openai:rejected_by_breaker') ?? 0;
    const responses = await Promise.all(Array.from({ length: 5 }, () => ask()));

    expect(vendor.calls()).toBe(0);
    expect(responses.every((r) => r.status === 429)).toBe(true);
    // review F-tests-2: FIVE shed calls must produce FIVE records. A per-call recorder
    // that fired once (or a transition-only one) reads identically under `> 0`.
    expect((recorder.snapshot().get('openai:rejected_by_breaker') ?? 0) - shedMetricBefore).toBe(
      responses.length,
    );
  });

  it('the breaker is keyed per tenant — the OTHER workspaces circuit is untouched', async () => {
    // ADR D2 proven through the real path: one noisy tenant must not deny service to
    // every other. The integration harness authenticates as a single workspace, so the
    // second tenant is asserted on the registry the app actually used — the same
    // instance, not a replica.
    const { registry, ask } = await boot({ halfOpenAfterMs: NO_HALF_OPEN_DURING_TEST });
    const circuit = registry.for('openai', DEFAULT_WORKSPACE_ID);
    for (let i = 0; i < MAX_FAILING_REQUESTS && circuit.state !== 'open'; i += 1) await ask();

    expect(circuit.state).toBe('open');
    expect(registry.for('openai', 'ws_other').state).toBe('closed');
    expect(registry.for('anthropic', DEFAULT_WORKSPACE_ID).state).toBe('closed');
  });

  it('the app wires ITS OWN registry into the provider it builds (wiring-triad pillar a)', async () => {
    // The test above injects an explicit `llmProvider`, which proves provider→breaker but
    // NOT that `app.ts` threads the registry into the provider IT constructs. This one
    // closes that gap: no explicit provider, `OPENAI_API_KEY` set so `selectLlmProvider`
    // takes the OpenAI branch, and a registry whose circuit is already open.
    //
    // No API key is needed, and no socket is opened: the breaker rejects BEFORE
    // `ensureClient()` runs, so the optional `openai` module is never even loaded. If the
    // registry were not threaded, this request would instead try to reach api.openai.com
    // with a fake key — and the assertion would fail loudly rather than silently pass.
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const keys: [string, string][] = [];
    const alwaysOpen = createBreakerRegistry({ ...FAST_CIRCUIT, isEnabled: () => true });
    const spyRegistry = {
      for: (provider: string, workspaceId: string) => {
        keys.push([provider, workspaceId]);
        return {
          state: 'open' as const,
          // A REAL domain error: the boundary maps on `instanceof`, so a look-alike
          // would prove nothing about the mapping this test also relies on.
          execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('openai', 'open')),
        };
      },
      size: () => alwaysOpen.size(),
    };

    const previousKey = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_API_KEY'] = 'sk-test-never-used';
    try {
      const app = createApp({ pool, embedder, retriever, breakerRegistry: spyRegistry });
      const res = await app.request('/v1/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
      });

      // The registry was consulted by the provider the APP built, with the tenant from
      // the resolved Principal — the per-call key resolution EC-1 demands.
      expect(keys).toEqual([['openai', DEFAULT_WORKSPACE_ID]]);
      expect(res.status).toBe(429);
    } finally {
      if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousKey;
    }
  });
});
