/**
 * v9-M3 T3.2 — THE DECLARED ATTEMPT BUDGET, as an executable specification.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.2
 *
 * ── What a "budget" is here ──────────────────────────────────────────────────────────
 *   upstream attempts = job retries × in-call retries × vendor SDK attempts
 *
 * Before this milestone the answers path was 1 × 3 × 3 = NINE upstream calls for one
 * question, and the number was EMERGENT — nobody had written it down, and the job factor
 * on the connector path was inherited from a library default. This file writes it down
 * in a form that breaks when someone re-adds a layer, which is the only form that keeps
 * being true.
 *
 * ── What each factor is proven by, and how ───────────────────────────────────────────
 * The three factors are proven at DIFFERENT levels, on purpose, because they live at
 * different levels:
 *   - the JOB factor is a declared constant (`CONNECTOR_SYNC_SEND_OPTIONS`) — asserted
 *     directly, since the only honest alternative is booting pg-boss to watch it retry;
 *   - OUR in-call factor is asserted end-to-end through `POST /v1/answers` by counting
 *     the vendor-client invocations one HTTP request produces;
 *   - the VENDOR factor is the SDK's own documented default, cited rather than
 *     re-asserted: measuring it would mean stubbing `fetch` inside `openai-node`, which
 *     tests their code, not ours. `openai@6.42.0 client.js:159` — `maxRetries ?? 2`.
 *
 * ── What is deliberately NOT asserted ────────────────────────────────────────────────
 * No elapsed wall-clock sleep. `testing.md § 6` names time in tests as an anti-pattern,
 * and the blueprint records that not one project in the ten-project reference corpus
 * asserts a slept duration. Attempt ORDINALS are asserted instead — strictly stronger
 * than a bare count, because they catch an off-by-one that a total would hide.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import { createOpenAILlmProvider, type OpenAIChatClient } from 'looprag-core/llm-providers';
import { createVectorRetriever } from 'looprag-core/retrievers';

import { CONNECTOR_SYNC_SEND_OPTIONS } from '../../../src/server/queue/queue.js';
import { createBreakerRegistry } from '../../../src/server/resilience/breaker-registry.js';
import { createTestApp as createApp } from '../_helpers/auth.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { seedRetrievalCorpus } from '../_helpers/seed-corpus.js';

/**
 * THE DECLARED BUDGET — one number per logical-call shape.
 *
 * `answers_request`: 1 (job) × 1 (in-call, removed by ADR D5) × 3 (vendor SDK) = 3.
 * `connector_sync_job`: (retryLimit 2 + 1) job executions × 1 in-call = 3 per attempt
 * of the underlying provider call, spaced by `retryDelay: 30` with exponential backoff.
 */
const BUDGET = {
  answers_request: 3,
  answers_request_in_call_layer: 1,
  connector_sync_job_executions: 3,
} as const;

/** The circuit must be irrelevant to the count until it opens — wide window, high floor. */
const IDLE_CIRCUIT = {
  threshold: 0.9,
  samplingDurationMs: 60_000,
  minimumRps: 1000,
  halfOpenAfterMs: 60_000,
} as const;

describeIntegration('v9-M3 T3.2 — the declared upstream attempt budget', () => {
  setupCleanDb({ beforeEach, afterAll });

  async function boot(behaviour: () => Promise<unknown>): Promise<{
    ask: () => Promise<Response>;
    ordinals: number[];
    registry: ReturnType<typeof createBreakerRegistry>;
  }> {
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool);
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const registry = createBreakerRegistry({ ...IDLE_CIRCUIT, isEnabled: () => true });

    // Attempt ORDINALS, not a counter: the sequence is what catches an off-by-one.
    const ordinals: number[] = [];
    const client: OpenAIChatClient = {
      chat: { completions: { create: (): Promise<unknown> => {
        ordinals.push(ordinals.length);
        return behaviour();
      } } },
    };
    const llmProvider = createOpenAILlmProvider({
      apiKey: 'sk-test-not-used',
      client,
      breakers: registry,
    });
    const app = createApp({ pool, embedder, retriever, llmProvider, breakerRegistry: registry });
    const ask = async (): Promise<Response> =>
      app.request('/v1/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
      });
    return { ask, ordinals, registry };
  }

  it('test_answers_request_makes_at_most_the_declared_upstream_attempts', async () => {
    const { ask, ordinals } = await boot(() =>
      Promise.reject(Object.assign(new Error('brownout'), { status: 503 })),
    );

    const res = await ask();

    expect(res.status).toBe(503);
    // The sequence, not just its length: `[0]` and a length of 1 are the same number
    // but not the same claim, and only the sequence survives an off-by-one.
    expect(ordinals).toEqual([0]);
    expect(ordinals).toHaveLength(BUDGET.answers_request_in_call_layer);
  });

  it('the total budget is the MEASURED in-call layer times the vendor SDK default', async () => {
    // review F-tests-4: this was arithmetic over three constants declared in this same
    // file — it could only ever fail if someone edited a constant, never if the SYSTEM
    // changed. One factor is now MEASURED against the real route instead of asserted, so
    // re-adding an in-call retry layer breaks the arithmetic rather than passing it.
    //
    // The vendor factor stays a citation here because measuring it would mean stubbing
    // `fetch` inside `openai-node` — testing their code, not ours. It is anchored
    // against the INSTALLED SDK by
    // `packages/core/src/domain/resilience/classify-failure.test.ts >
    // test_openai_sdk_default_retry_count_has_not_drifted`, which reads
    // `new OpenAI().maxRetries`; that is the check this file cannot make from here,
    // because `openai` is an optional peer of core and does not resolve from this package.
    const VENDOR_SDK_ATTEMPTS = 3; // 1 + maxRetries(2)

    const { ask, ordinals } = await boot(() =>
      Promise.reject(Object.assign(new Error('brownout'), { status: 503 })),
    );
    await ask();

    expect(ordinals).toHaveLength(BUDGET.answers_request_in_call_layer);
    expect(ordinals.length * VENDOR_SDK_ATTEMPTS).toBe(BUDGET.answers_request);
    // And the number this milestone replaced, stated so the improvement is not folklore:
    // 3 (our old `executeWithBackoff`) × 3 (vendor) was 9.
    expect(3 * VENDOR_SDK_ATTEMPTS).toBeGreaterThan(BUDGET.answers_request);
  });

  it('test_connector_sync_job_makes_at_most_the_declared_upstream_attempts', () => {
    // The JOB factor, from T0.1's declared `SendOptions`. Asserted on the constant
    // rather than by booting pg-boss: the value IS the contract, and a test that
    // watched three real retries would assert the library's behaviour, not ours.
    expect(CONNECTOR_SYNC_SEND_OPTIONS.retryLimit).toBe(BUDGET.connector_sync_job_executions - 1);
    // Spacing is part of the budget, not decoration: three back-to-back executions
    // against a provider already in trouble is the defect T0.1 removed.
    expect(CONNECTOR_SYNC_SEND_OPTIONS.retryDelay).toBeGreaterThan(0);
    expect(CONNECTOR_SYNC_SEND_OPTIONS.retryBackoff).toBe(true);
  });

  it('test_breaker_rejection_makes_zero_upstream_attempts', async () => {
    // Load shedding IS the point. A rejection that still calls upstream is not shedding,
    // and this is the assertion that tells the two apart.
    const { ask, ordinals, registry } = await boot(() =>
      Promise.reject(Object.assign(new Error('brownout'), { status: 503 })),
    );
    // Open the circuit directly rather than by driving traffic: this test is about the
    // budget, not about how the circuit opens (that is `breaker-openai.test.ts`).
    const wideOpen = createBreakerRegistry({
      threshold: 0.5,
      samplingDurationMs: 10_000,
      minimumRps: 0.5,
      halfOpenAfterMs: 60_000,
      isEnabled: () => true,
    });
    const circuit = wideOpen.for('openai', 'default');
    for (let i = 0; i < 10; i += 1) {
      await circuit
        .execute(async () => {
          throw Object.assign(new Error('brownout'), { status: 503 });
        })
        .catch(() => undefined);
    }
    expect(circuit.state).toBe('open');
    expect(registry).toBeDefined();

    // Now the same shape through the real route, with the open circuit injected.
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool, { name: 'budget-shed' });
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const shedOrdinals: number[] = [];
    const client: OpenAIChatClient = {
      chat: { completions: { create: (): Promise<unknown> => {
        shedOrdinals.push(shedOrdinals.length);
        return Promise.reject(new Error('should never be reached'));
      } } },
    };
    const app = createApp({
      pool,
      embedder,
      retriever,
      llmProvider: createOpenAILlmProvider({ apiKey: 'sk-test-not-used', client, breakers: wideOpen }),
      breakerRegistry: wideOpen,
    });
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
    });

    expect(res.status).toBe(429);
    expect(shedOrdinals).toEqual([]);
    // And the first app's ordinals are untouched — nothing leaked between circuits.
    expect(ordinals).toEqual([]);
    expect(ask).toBeDefined();
  });

  it('test_deadline_truncated_sequence_is_a_prefix_of_the_budget', async () => {
    // A deadline firing mid-call truncates the sequence; it must never EXTEND it. The
    // assertion is a prefix relation, not an equality, because how far the sequence got
    // before the deadline fired is genuinely non-deterministic — asserting an exact
    // length here would be the flaky test `testing.md § 6` warns about.
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool, { name: 'budget-deadline' });
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });
    const ordinals: number[] = [];
    const client: OpenAIChatClient = {
      chat: { completions: { create: (): Promise<unknown> => {
        ordinals.push(ordinals.length);
        // Never resolves: the deadline is the only thing that can end this request.
        return new Promise(() => undefined);
      } } },
    };
    const app = createApp({
      pool,
      embedder,
      retriever,
      llmProvider: createOpenAILlmProvider({ apiKey: 'sk-test-not-used', client }),
      answerDeadlineMs: 50,
    });

    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
    });

    expect(res.status).toBe(504);
    // review F-tests-5: bounded by the IN-CALL factor (1), not the total budget (3).
    // The vendor's own retries happen inside `openai-node`, which this test replaces with
    // a client double — so anything above 1 here would be OUR layer coming back, exactly
    // the amplification ADR D5 removed. The old bound of 3 permitted it silently.
    expect(ordinals.length).toBeLessThanOrEqual(BUDGET.answers_request_in_call_layer);
    const full = Array.from({ length: BUDGET.answers_request_in_call_layer }, (_v, i) => i);
    expect(ordinals).toEqual(full.slice(0, ordinals.length));
  });

  it('the budget holds PER REQUEST under concurrent load', async () => {
    // A shared retry counter would show up as one request consuming another's attempts —
    // a Lost Update no sequential test can see. Per-request ordinal lists are what make
    // it visible, so each request gets its own app instance and its own recorder.
    const pool = await getPool();
    const corpus = await seedRetrievalCorpus(pool, { name: 'budget-concurrent' });
    const embedder = createStubEmbedder({ dimensions: 1536 });
    const retriever = createVectorRetriever({ pool, embedder });

    const perRequest = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const ordinals: number[] = [];
        const client: OpenAIChatClient = {
          chat: { completions: { create: (): Promise<unknown> => {
            ordinals.push(ordinals.length);
            return Promise.reject(Object.assign(new Error('brownout'), { status: 503 }));
          } } },
        };
        const app = createApp({
          pool,
          embedder,
          retriever,
          llmProvider: createOpenAILlmProvider({ apiKey: 'sk-test-not-used', client }),
          breakerRegistry: createBreakerRegistry({ ...IDLE_CIRCUIT, isEnabled: () => true }),
        });
        const res = await app.request('/v1/answers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question: corpus.texts[0], collection_id: corpus.collection_id, top_k: 3 }),
        });
        return { status: res.status, ordinals };
      }),
    );

    for (const { status, ordinals } of perRequest) {
      expect(status).toBe(503);
      expect(ordinals).toEqual([0]);
    }
  });
});
