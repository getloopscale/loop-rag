/**
 * Contract tests — POST /v1/answers/stream (r4-api-answers-streaming T1.1).
 *
 * In-memory collections + stub pipeline (no DB). The SSE event sequence,
 * pre-stream JSON validation, and mid-stream error frame are exercised via
 * `app.request` (reading the full SSE body text). The abort/cancellation
 * invariants (EC-1 + cancellation propagation) are exercised deterministically
 * against the extracted `pumpAnswerStream` seam with a fake SSE writer — no
 * flaky real-connection abort.
 */
import type { AnswerDelta, Pipeline } from 'looprag-core/pipeline';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import {
  pumpAnswerStream,
  type AnswerStreamRequest,
  type SSEWriter,
} from '../../src/server/handlers/answers-stream.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

const CITATIONS_DELTA: AnswerDelta = {
  type: 'citations',
  citations: [{ document_id: 'doc_0xxxxxxxxxxxxxxxxxxxxxxx', chunk_id: 'chk_0xxxxxxxxxxxxxxxxxxxxxxx' }],
  retrieved_chunks: [],
};
const DONE_DELTA: AnswerDelta = { type: 'done', outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };

/** Stub pipeline whose answerStream yields the given deltas (then optionally throws). */
function streamingPipeline(deltas: AnswerDelta[], throwAfter?: Error): Pipeline {
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(),
     
    async *answerStream() {
      for (const d of deltas) yield d;
      if (throwAfter !== undefined) throw throwAfter;
    },
  } as unknown as Pipeline;
}

/** A fake SSE writer recording frames + abort wiring (for the pump seam tests). */
function fakeWriter(): {
  writer: SSEWriter;
  frames: { event?: string; data: string }[];
  fireAbort: () => void;
  setAborted: (v: boolean) => void;
} {
  const frames: { event?: string; data: string }[] = [];
  let aborted = false;
  let abortListener: (() => void) | undefined;
  const writer: SSEWriter = {
    get aborted() {
      return aborted;
    },
    onAbort(listener) {
      abortListener = listener;
    },
    writeSSE(message) {
      frames.push(message);
      return Promise.resolve();
    },
  };
  return {
    writer,
    frames,
    fireAbort: () => abortListener?.(),
    setAborted: (v) => {
      aborted = v;
    },
  };
}

const REQ: AnswerStreamRequest = { question: 'q', top_k: 5, collection_id: 'col_x' };

describe('POST /v1/answers/stream (r4-api-answers-streaming T1.1)', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp(pipeline: Pipeline) {
    return createApp({ collectionsRepository: collectionsRepo, pipeline });
  }

  function post(app: ReturnType<typeof createApp>, body: unknown) {
    return app.request('/v1/answers/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  it('test_stream_route_returns_event_stream_content_type', async () => {
    const app = makeApp(streamingPipeline([DONE_DELTA]));
    const res = await post(app, { question: 'hi', collection_id: seedCollectionId });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
  });

  it('test_stream_emits_delta_then_citations_then_done_in_order', async () => {
    const deltas: AnswerDelta[] = [
      { type: 'delta', text: 'He' },
      { type: 'delta', text: 'llo' },
      CITATIONS_DELTA,
      DONE_DELTA,
    ];
    const app = makeApp(streamingPipeline(deltas));
    const res = await post(app, { question: 'hi', collection_id: seedCollectionId });
    const body = await res.text();
    const events = [...body.matchAll(/^event:\s*(\S+)$/gm)].map((m) => m[1]);
    expect(events).toEqual(['delta', 'delta', 'citations', 'done']);
    expect(body).toContain('data: {"type":"delta","text":"He"}');
  });

  it('test_stream_invalid_json_returns_400_json', async () => {
    const app = makeApp(streamingPipeline([DONE_DELTA]));
    const res = await post(app, '{ not json');
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect((await res.json()) as { error: string }).toEqual({ error: 'invalid_json' });
  });

  it('test_stream_empty_question_returns_400_json', async () => {
    const app = makeApp(streamingPipeline([DONE_DELTA]));
    const res = await post(app, { question: '   ', collection_id: seedCollectionId });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({ error: 'empty_question' });
  });

  it('test_stream_collection_not_found_returns_404_json', async () => {
    const app = makeApp(streamingPipeline([DONE_DELTA]));
    const res = await post(app, { question: 'hi', collection_id: 'col_unknown' });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('collection_not_found');
  });

  it('test_stream_midstream_error_emits_error_event', async () => {
    const { PipelineError } = await import('looprag-core/pipeline');
    const app = makeApp(
      streamingPipeline([{ type: 'delta', text: 'partial' }], new PipelineError('boom', null, {})),
    );
    const res = await post(app, { question: 'hi', collection_id: seedCollectionId });
    const body = await res.text();
    expect(body).toContain('event: delta');
    expect(body).toContain('event: error');
    expect(body).toContain('streaming_failed');
  });

  it('test_stream_unexpected_error_emits_generic_error_event', async () => {
    const app = makeApp(streamingPipeline([], new Error('boom')));
    const res = await post(app, { question: 'hi', collection_id: seedCollectionId });
    const body = await res.text();
    expect(body).toContain('event: error');
    expect(body).toContain('internal_error');
  });

  // --- abort / cancellation invariants via the pumpAnswerStream seam ---

  it('test_client_abort_aborts_answerstream_signal', async () => {
    // cancellation propagation: firing onAbort aborts the signal passed to answerStream.
    let captured: AbortSignal | undefined;
    const pipeline = {
       
      async *answerStream(_q: string, opts?: { signal?: AbortSignal }) {
        captured = opts?.signal;
        yield DONE_DELTA;
      },
    } as unknown as Pick<Pipeline, 'answerStream'>;
    const fake = fakeWriter();
    await pumpAnswerStream(fake.writer, pipeline, REQ);
    expect(captured).toBeDefined();
    expect(captured!.aborted).toBe(false);
    fake.fireAbort();
    expect(captured!.aborted).toBe(true);
  });

  it('test_stream_no_write_after_abort', async () => {
    // EC-1: once aborted, the loop breaks and no frame is written.
    const fake = fakeWriter();
    fake.setAborted(true);
    const pipeline = streamingPipeline([
      { type: 'delta', text: 'a' },
      CITATIONS_DELTA,
      DONE_DELTA,
    ]);
    await pumpAnswerStream(fake.writer, pipeline, REQ);
    expect(fake.frames).toHaveLength(0);
  });
});
