/**
 * v9-M3 T0.2 — `POST /v1/answers` request deadline + client-disconnect cancellation.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T0.2 (ADR D1)
 *
 * The sibling `/v1/answers/stream` has cancelled upstream work on client disconnect
 * since r4-api-answers-streaming (`answers-stream.ts:169-170`); `/v1/answers` had
 * NOTHING. `AnswerOptions.signal` (`pipeline/types.ts:124`) and its forwarding to the
 * LLM (`pipeline/answer.ts:53`) already existed — only the handler was missing.
 *
 * The non-obvious part these tests pin is WHY the read must be eager. See
 * `withLazyClientSignal` below.
 */
import type { Answer } from 'looprag-contract/answer';
import { LlmProviderError } from 'looprag-core/llm-providers';
import { PipelineError } from 'looprag-core/pipeline';
import type { Pipeline } from 'looprag-core/pipeline';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../app.js';
import { createExternalCallRecorder } from '../resilience/external-call-metrics.js';
import { createInMemoryCollectionsRepository } from '../store/collections-store.js';

import type { AnswersRoutesDeps } from './answers.js';

const ANSWER: Answer = {
  id: 'ans_abcdefghijklmnopqrstuvwx',
  status: 'completed',
  answer: 'ok',
  citations: [],
  retrieved_chunks: [],
  trace_id: 'trc_t',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

/** Captures the `AnswerOptions` the handler hands to `pipeline.answer`, and lets the
 * test decide when (or whether) the call settles. */
function makeCapturingPipeline(behaviour: 'resolve' | 'hang'): {
  pipeline: Pipeline;
  captured: () => { signal?: AbortSignal } | undefined;
  answer: ReturnType<typeof vi.fn>;
} {
  let seen: { signal?: AbortSignal } | undefined;
  const answer = vi.fn(async (_q: string, opts: { signal?: AbortSignal }) => {
    seen = opts;
    if (behaviour === 'hang') await new Promise(() => undefined); // never settles
    return ANSWER;
  });
  const pipeline = {
    ingest: vi.fn(),
    query: vi.fn(),
    answer,
    async *answerStream() {
      yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  } as unknown as Pipeline;
  return { pipeline, captured: () => seen, answer };
}

/**
 * Reproduces `@hono/node-server@1.19.14`'s LAZY request-AbortController contract:
 *
 *   - the controller is created only on the FIRST read of `.signal`
 *     (`dist/index.mjs:117` — `this[abortControllerKey] ||= new AbortController()`);
 *   - the outgoing-`close` handler is a no-op guarded by `if (abortController)`
 *     (`dist/index.mjs:591-592`).
 *
 * So a handler that reads `c.req.raw.signal` lazily — after the long await, or only
 * inside its catch — never causes the controller to exist, and the client disconnect
 * then aborts NOTHING. `closeClient()` below is deliberately a no-op in exactly that
 * case, which is what makes the eager read testable rather than merely asserted.
 */
function withLazyClientSignal(req: Request): { req: Request; closeClient: () => void } {
  let ac: AbortController | undefined;
  Object.defineProperty(req, 'signal', {
    configurable: true,
    get(): AbortSignal {
      ac ??= new AbortController();
      return ac.signal;
    },
  });
  return { req, closeClient: (): void => ac?.abort() };
}

function body(collectionId: string): string {
  return JSON.stringify({ question: 'q?', collection_id: collectionId });
}

function postRequest(collectionId: string): Request {
  return new Request('http://local/v1/answers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body(collectionId),
  });
}

describe('POST /v1/answers — request deadline + client-disconnect cancellation (v9-M3 T0.2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let collectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    collectionId = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  it('test_answers_propagates_client_disconnect_to_pipeline', async () => {
    // Arrange — a pipeline that hangs, and a request whose AbortController only
    // exists if the handler read `.signal` (the node-server contract).
    const { pipeline, captured, answer } = makeCapturingPipeline('hang');
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const { req, closeClient } = withLazyClientSignal(postRequest(collectionId));

    // Act — fire the request, let the handler reach the pipeline, then disconnect.
    const inflight = app.request(req);
    await vi.waitFor(() => expect(answer).toHaveBeenCalled());
    closeClient();

    // Assert — the signal the pipeline received observed the disconnect.
    await vi.waitFor(() => expect(captured()?.signal?.aborted).toBe(true));
    await inflight;
  });

  it('test_answers_aborts_upstream_when_deadline_exceeded', async () => {
    const { pipeline, captured } = makeCapturingPipeline('hang');
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      answerDeadlineMs: 10,
    });

    const res = await app.request(postRequest(collectionId));

    expect(captured()?.signal?.aborted).toBe(true);
    expect(res.status).not.toBe(500);
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ error: 'deadline_exceeded' });
  });

  it('test_answers_deadline_timer_is_cleared_on_success', async () => {
    vi.useFakeTimers();
    try {
      const { pipeline } = makeCapturingPipeline('resolve');
      const app = createApp({
        collectionsRepository: collectionsRepo,
        pipeline,
        answerDeadlineMs: 60_000,
      });

      const res = await app.request(postRequest(collectionId));

      expect(res.status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('test_answers_short_circuits_when_signal_already_aborted', async () => {
    const { pipeline, answer } = makeCapturingPipeline('resolve');
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });
    const ac = new AbortController();
    ac.abort();
    const req = postRequest(collectionId);
    Object.defineProperty(req, 'signal', { configurable: true, get: () => ac.signal });

    const res = await app.request(req);

    expect(answer).not.toHaveBeenCalled();
    expect(res.status).toBe(408);
  });

  it('test_answers_reads_signal_before_body_parse_without_breaking_validation', async () => {
    // EC-5 — the eager `.signal` read materialises the request cache ahead of the
    // handler's own `c.req.json()`. A malformed body must still return the existing
    // typed 400, not a shape mangled by the earlier read.
    const { pipeline } = makeCapturingPipeline('resolve');
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });

    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
  });

  it('test_answers_stream_route_needs_no_new_dep', async () => {
    // EC-8 — `answers-stream.ts:239` takes `AnswersRoutesDeps`. A REQUIRED deadline
    // field would force the SSE sibling to change; this pins that it stays optional.
    const preChangeDeps = {
      collectionsRepo,
      pipeline: makeCapturingPipeline('resolve').pipeline,
    } satisfies AnswersRoutesDeps;
    expect(preChangeDeps.pipeline).toBeDefined();

    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: preChangeDeps.pipeline,
    });
    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body(collectionId),
    });
    expect(res.status).toBe(200);
  });

  it('test_answers_stream_abort_behaviour_unchanged', async () => {
    // Regression pin on the parity reference: the SSE sibling still streams to
    // completion and still owns its own `stream.onAbort` controller.
    const { pipeline } = makeCapturingPipeline('resolve');
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline });

    const res = await app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body(collectionId),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toContain('done');
  });

  // --- Concurrency / race determinism (plan § T0.2 Concurrency tests) ---------
  //
  // Both orderings are pinned EXPLICITLY rather than assumed. They are made
  // deterministic by construction — in each case exactly one of the two triggers
  // can ever fire — so no wall-clock sleep is asserted (`testing.md § 6`).

  it('client abort BEFORE the deadline yields the client-gone path, not deadline_exceeded', async () => {
    const { pipeline, answer } = makeCapturingPipeline('hang');
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      answerDeadlineMs: 600_000, // cannot fire within the test
    });
    const { req, closeClient } = withLazyClientSignal(postRequest(collectionId));

    const inflight = app.request(req);
    await vi.waitFor(() => expect(answer).toHaveBeenCalled());
    closeClient();
    const res = await inflight;

    expect(res.status).toBe(408);
  });

  it('deadline BEFORE any client abort yields deadline_exceeded', async () => {
    const { pipeline } = makeCapturingPipeline('hang');
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      answerDeadlineMs: 5, // the client never aborts in this test
    });

    const res = await app.request(postRequest(collectionId));

    expect(res.status).toBe(504);
  });

  it('no abort listener accumulates on the client signal across successful requests', async () => {
    // A long-lived caller signal reused across many requests must not grow a
    // listener per request. `clear()` on the success path is what prevents it.
    const { pipeline } = makeCapturingPipeline('resolve');
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline,
      answerDeadlineMs: 60_000,
    });
    const shared = new AbortController();
    const added: string[] = [];
    const removed: string[] = [];
    type AddArgs = Parameters<AbortSignal['addEventListener']>;
    type RemoveArgs = Parameters<AbortSignal['removeEventListener']>;
    const realAdd = shared.signal.addEventListener.bind(shared.signal);
    const realRemove = shared.signal.removeEventListener.bind(shared.signal);
    vi.spyOn(shared.signal, 'addEventListener').mockImplementation((...args: AddArgs) => {
      added.push(String(args[0]));
      realAdd(...args);
    });
    vi.spyOn(shared.signal, 'removeEventListener').mockImplementation((...args: RemoveArgs) => {
      removed.push(String(args[0]));
      realRemove(...args);
    });

    for (let i = 0; i < 3; i += 1) {
      const req = postRequest(collectionId);
      Object.defineProperty(req, 'signal', { configurable: true, get: () => shared.signal });
      expect((await app.request(req)).status).toBe(200);
    }

    expect(added.filter((t) => t === 'abort')).toHaveLength(3);
    expect(removed.filter((t) => t === 'abort')).toHaveLength(3);
  });
});

/**
 * v9-M3 T1.2 wiring — the recorder must actually FIRE on the real route.
 *
 * `cycle-implement.md`'s wiring triad and the plan's Global DoD both say the same thing:
 * compiling and passing unit tests is NOT proof the wiring fires. These drive the real
 * `createApp` route and assert the counter the composition root injected actually moved.
 */
describe('POST /v1/answers — external-call outcome recording (v9-M3 T1.2)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let collectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    collectionId = (await collectionsRepo.create('default', { name: 'seed', metadata: {} })).id;
  });

  it('records a success outcome for the configured provider on the happy path', async () => {
    const recorder = createExternalCallRecorder();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeCapturingPipeline('resolve').pipeline,
      externalCallRecorder: recorder,
    });

    expect((await app.request(postRequest(collectionId))).status).toBe(200);

    expect(recorder.snapshot().get('openai:success')).toBe(1);
  });

  it('records deadline_exceeded — distinguishable from a provider failure', async () => {
    const recorder = createExternalCallRecorder();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeCapturingPipeline('hang').pipeline,
      answerDeadlineMs: 5,
      externalCallRecorder: recorder,
    });

    expect((await app.request(postRequest(collectionId))).status).toBe(504);

    expect(recorder.snapshot().get('openai:deadline_exceeded')).toBe(1);
    expect(recorder.snapshot().get('openai:retryable_failure')).toBeUndefined();
  });

  function appThatFailsWith(err: unknown, recorder: ReturnType<typeof createExternalCallRecorder>) {
    const failing = {
      ingest: vi.fn(), query: vi.fn(),
      answer: vi.fn(async () => { throw err; }),
      async *answerStream() { yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'a', trace_id: 't', created_at: '' }; },
    } as unknown as Pipeline;
    return createApp({
      collectionsRepository: collectionsRepo, pipeline: failing, externalCallRecorder: recorder,
    });
  }

  it('classifies a wrapped provider failure through the shared classifier', async () => {
    // The metric and the (future) breaker consume the SAME classifier, so they agree by
    // construction. Note the WRAPPER: the raw vendor error never reaches this handler —
    // the provider wraps it in LlmProviderError with the real error on `cause`. A
    // classifier reading only the top level would score this `terminal` and leave the
    // breaker inert while every unit test stayed green.
    const recorder = createExternalCallRecorder();
    const app = appThatFailsWith(
      new LlmProviderError('openai chat failed', Object.assign(new Error('upstream'), { status: 503 })),
      recorder,
    );

    await Promise.resolve(app.request(postRequest(collectionId))).catch(() => undefined);

    expect(recorder.snapshot().get('openai:retryable_failure')).toBe(1);
  });

  it('a steady 401 is terminal — the failure class that must NEVER open a circuit', async () => {
    const recorder = createExternalCallRecorder();
    const app = appThatFailsWith(
      new LlmProviderError('openai chat failed', Object.assign(new Error('bad key'), { status: 401 })),
      recorder,
    );

    await Promise.resolve(app.request(postRequest(collectionId))).catch(() => undefined);

    expect(recorder.snapshot().get('openai:terminal_failure')).toBe(1);
    expect(recorder.snapshot().get('openai:retryable_failure')).toBeUndefined();
  });

  it('does NOT count our own PipelineError as a provider outcome', async () => {
    // Negative case. A PipelineError is OUR orchestration failing, not the provider.
    // Counting it would both pollute the error rate and — because no classifier rule
    // matches it — raise the EC-3 `unclassified` alarm for something that was never a
    // vendor error.
    const recorder = createExternalCallRecorder();
    const app = appThatFailsWith(new PipelineError('answer synthesis failed'), recorder);

    await Promise.resolve(app.request(postRequest(collectionId))).catch(() => undefined);

    expect(recorder.snapshot().size).toBe(0);
  });

  it('an unrecognised VENDOR error shape surfaces as unclassified (EC-3)', async () => {
    // The blind spot as a visible number: a provider error the classifier cannot read
    // is neither retried nor counted, which is strictly worse than the pre-milestone
    // behaviour. Non-zero here in production means a vendor shape has drifted.
    const recorder = createExternalCallRecorder();
    const app = appThatFailsWith(new LlmProviderError('chat failed', new Error('mystery shape')), recorder);

    await Promise.resolve(app.request(postRequest(collectionId))).catch(() => undefined);

    expect(recorder.snapshot().get('openai:unclassified')).toBe(1);
  });

  it('does NOT count a client disconnect as a provider outcome', async () => {
    // Negative case, and it is load-bearing: our caller hanging up says nothing about
    // provider health. Counting it would inflate the error rate that T2.2's threshold
    // is derived from, moving the threshold for an unrelated reason.
    const recorder = createExternalCallRecorder();
    const { pipeline, answer } = makeCapturingPipeline('hang');
    const app = createApp({
      collectionsRepository: collectionsRepo, pipeline,
      answerDeadlineMs: 600_000, externalCallRecorder: recorder,
    });
    const { req, closeClient } = withLazyClientSignal(postRequest(collectionId));

    const inflight = app.request(req);
    await vi.waitFor(() => expect(answer).toHaveBeenCalled());
    closeClient();
    expect((await inflight).status).toBe(408);

    expect(recorder.snapshot().size).toBe(0);
  });

  it('the workspace id never becomes a counter key, even on the real route', async () => {
    const recorder = createExternalCallRecorder();
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: makeCapturingPipeline('resolve').pipeline,
      externalCallRecorder: recorder,
    });

    await app.request(postRequest(collectionId));

    expect([...recorder.snapshot().keys()]).toEqual(['openai:success']);
  });
});
