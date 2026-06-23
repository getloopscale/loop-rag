import { describe, expect, it, vi } from 'vitest';

import { AuthenticationError, RagStreamError, RagUserAbortError } from './errors.js';
import { streamSSE } from './streaming.js';
import type { AnswerDelta } from './types.js';

/** Build a real SSE Response from raw chunk strings (chunks ≠ frames — may split). */
function sseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(enc.encode(ch));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

async function collect(it: AsyncIterable<AnswerDelta>): Promise<AnswerDelta[]> {
  const out: AnswerDelta[] = [];
  for await (const d of it) out.push(d);
  return out;
}

const DELTA = 'event: delta\ndata: {"type":"delta","text":"hi"}\n\n';
const CITES = 'event: citations\ndata: {"type":"citations","citations":[],"retrieved_chunks":[]}\n\n';
const DONE = 'event: done\ndata: {"type":"done","id":"a1","trace_id":"t1","created_at":"2026-06-22"}\n\n';

describe('streamSSE (T3.1, ADR D5)', () => {
  it('test_parses_delta_citations_done_sequence', async () => {
    const out = await collect(streamSSE(sseResponse([DELTA, CITES, DONE])));
    expect(out.map((d) => d.type)).toEqual(['delta', 'citations', 'done']);
    expect((out[0] as { text: string }).text).toBe('hi');
  });

  it('test_throws_ragapierror_on_event_error', async () => {
    const errFrame = 'event: error\ndata: {"error":"streaming_failed"}\n\n';
    await expect(collect(streamSSE(sseResponse([DELTA, errFrame])))).rejects.toBeInstanceOf(RagStreamError);
  });

  it('test_handles_frame_split_across_chunks', async () => {
    // Split the single DELTA frame across two reader chunks.
    const mid = Math.floor(DELTA.length / 2);
    const out = await collect(streamSSE(sseResponse([DELTA.slice(0, mid), DELTA.slice(mid) + DONE])));
    expect(out.map((d) => d.type)).toEqual(['delta', 'done']);
  });

  it('test_done_terminates_iteration', async () => {
    const extra = 'event: delta\ndata: {"type":"delta","text":"after"}\n\n';
    const out = await collect(streamSSE(sseResponse([DONE, extra])));
    expect(out.map((d) => d.type)).toEqual(['done']); // nothing after done
  });

  it('test_stream_throws_typed_error_on_pre_200_failure (EC-3)', async () => {
    const res = new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    await expect(collect(streamSSE(res))).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('test_stream_handles_null_body (EC-6)', async () => {
    const res = { ok: true, status: 200, headers: new Headers(), body: null } as unknown as Response;
    expect(await collect(streamSSE(res))).toEqual([]);
  });

  // Concurrency test (cancellation propagation, D5 / Drawback "SSE abort leak").
  it('test_abort_stops_iteration_releases_reader_and_throws_useraborterror', async () => {
    const cancel = vi.fn(async () => undefined);
    const controller = new AbortController();
    // Fake reader: first read yields one delta, second read rejects with AbortError
    // once the signal is aborted (simulating fetch body cancellation).
    let reads = 0;
    const enc = new TextEncoder();
    const reader = {
      read: vi.fn(async () => {
        reads += 1;
        if (reads === 1) return { value: enc.encode(DELTA), done: false };
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      }),
      cancel,
    };
    const res = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader },
    } as unknown as Response;

    const iter = streamSSE(res, controller.signal)[Symbol.asyncIterator]();
    const first = await iter.next();
    expect((first.value as { type: string }).type).toBe('delta');
    controller.abort();
    await expect(iter.next()).rejects.toBeInstanceOf(RagUserAbortError);
    expect(cancel).toHaveBeenCalledTimes(1); // reader released — no leaked body
  });
});
