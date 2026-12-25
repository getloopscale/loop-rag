/**
 * v9-M3 review F-dom-1 (BLOCKER) — the API path's external-call log line must actually
 * leave the process.
 *
 * ── What was broken ──────────────────────────────────────────────────────────────────
 * `app.ts` defaulted the logger for the observability middleware
 * (`options.logger ?? createJsonLogger()`) but passed it to the external-call recorder
 * only `if (options.logger !== undefined)`. `server.ts` never sets it, so in the
 * PRODUCTION boot path the recorder's log sink was `undefined` and every `external_call`
 * event was recorded to an in-process counter that nothing reads and then dropped.
 *
 * This repo has no OpenTelemetry SDK registered and `snapshot()` has no non-test
 * consumer, so that structured log line is the ONLY channel by which an operator can
 * observe an external-call outcome. Silent is the whole defect: the counter still moved,
 * the recorder unit tests still passed, and nothing came out.
 *
 * ── Why the assertion is on `console.log` ────────────────────────────────────────────
 * That is the honest end of the channel. `createJsonLogger()`'s default sink IS
 * `console.log` (`shared/logger.ts`), so asserting there proves the line reached the
 * process boundary rather than merely reaching a logger object the test handed in. A
 * test that injected a spy logger would have passed BEFORE the fix too — the
 * `options.logger !== undefined` branch was the working one.
 */
import type { Answer } from 'looprag-contract/answer';
import type { AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

const BASE_ANSWER: Answer = {
  id: 'ans_abcdefghijklmnopqrstuvwx',
  status: 'completed',
  answer: 'answer',
  citations: [],
  retrieved_chunks: [],
  trace_id: 'trc_x',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

function stubPipeline(answer: Answer = BASE_ANSWER): Pipeline {
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: (_q: string, _opts: AnswerOptions = {}) => Promise.resolve(answer),
  } as unknown as Pipeline;
}

/** Every JSON line the default logger sink emitted, parsed. Non-JSON lines are ignored. */
function loggedObjects(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls
    .map((call): Record<string, unknown> | undefined => {
      try {
        return JSON.parse(String(call[0])) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    })
    .filter((o): o is Record<string, unknown> => o !== undefined);
}

describe('external-call recorder wiring on the API path (review F-dom-1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('test_external_call_outcome_is_logged_when_no_logger_is_injected', async () => {
    // Arrange — the PRODUCTION shape: no `logger`, no `externalCallRecorder`. This is
    // exactly what `server.ts` builds, and exactly what emitted nothing before the fix.
    const app = createApp({ collectionsRepository: collectionsRepo, pipeline: stubPipeline() });

    // Act
    const res = await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });

    // Assert — the outcome left the process, with the field names a dashboard binds to.
    expect(res.status).toBe(200);
    const externalCalls = loggedObjects(logSpy).filter((o) => o['msg'] === 'external_call');
    expect(externalCalls).toHaveLength(1);
    expect(externalCalls[0]).toMatchObject({ outcome: 'success', level: 'info' });
    expect(externalCalls[0]).toHaveProperty('latency_ms');
  });

  it('counts a model call only when there was one: not when the search found nothing', async () => {
    const ask = async (answer: Answer): Promise<unknown> => {
      const app = createApp({ collectionsRepository: collectionsRepo, pipeline: stubPipeline(answer) });
      const res = await app.request('/v1/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
      });
      return ((await res.json()) as Answer).outcome;
    };

    expect(await ask({ ...BASE_ANSWER, outcome: 'no_evidence' })).toBe('no_evidence');
    expect(loggedObjects(logSpy).filter((o) => o['msg'] === 'external_call')).toHaveLength(0);
  });

  it('an injected logger still receives the line (the branch that already worked)', async () => {
    // Guard against "fixing" the default by dropping the injection seam: both paths must
    // reach a sink, and this one is what every existing integration assertion relies on.
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    const logger = {
      info: (obj: Record<string, unknown>, msg: string) => lines.push({ obj, msg }),
      warn: () => undefined,
      error: () => undefined,
    };
    const app = createApp({
      collectionsRepository: collectionsRepo,
      pipeline: stubPipeline(),
      logger,
    });

    await app.request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'q', collection_id: seedCollectionId }),
    });

    expect(lines.filter((l) => l.msg === 'external_call')).toHaveLength(1);
  });
});
