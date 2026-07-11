import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';
import type { AnswerDelta } from '../types.js';

const DELTA = 'event: delta\ndata: {"type":"delta","text":"hi"}\n\n';
const DONE = 'event: done\ndata: {"type":"done","id":"a1","trace_id":"t1","created_at":"2026-06-22"}\n\n';

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(enc.encode(ch));
      controller.close();
    },
  });
}

describe('Answers resource (T2.2 + T3.1)', () => {
  it('create posts body to /v1/answers', async () => {
    let url = '';
    const fetch: FetchLike = async (u, init) => {
      url = u;
      void init;
      return new Response(JSON.stringify({ id: 'a1' }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.answers.create({ question: 'q', collection_id: 'c1' });
    expect(out).toEqual({ id: 'a1' });
    expect(url).toBe('http://h/v1/answers');
  });

  it('stream yields delta then done over SSE', async () => {
    const fetch: FetchLike = async (u, init) => {
      expect(u).toBe('http://h/v1/answers/stream');
      const headers = init?.headers as Record<string, string>;
      expect(headers['Accept']).toBe('text/event-stream');
      return new Response(sseBody([DELTA, DONE]), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out: AnswerDelta[] = [];
    for await (const d of c.answers.stream({ question: 'q', collection_id: 'c1' })) out.push(d);
    expect(out.map((d) => d.type)).toEqual(['delta', 'done']);
  });
});

describe('Answers self_check (M0)', () => {
  it('create sends self_check in the body', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(JSON.stringify({ id: 'a1', confidence: 'high' }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.answers.create({ question: 'q', collection_id: 'c1', self_check: true });
    expect(JSON.parse(body as string)).toMatchObject({ self_check: true });
    expect((out as { confidence?: string }).confidence).toBe('high');
  });

  it('stream done delta exposes confidence', async () => {
    const DONE_CONF =
      'event: done\ndata: {"type":"done","id":"a1","trace_id":"t1","created_at":"2026-06-23","confidence":"high"}\n\n';
    const fetch: FetchLike = async () => new Response(sseBody([DELTA, DONE_CONF]), { status: 200 });
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out: AnswerDelta[] = [];
    for await (const d of c.answers.stream({ question: 'q', collection_id: 'c1', self_check: true })) out.push(d);
    const done = out.find((d) => d.type === 'done') as Extract<AnswerDelta, { type: 'done' }>;
    expect(done.confidence).toBe('high');
  });
});

describe('Answers corrective (M1)', () => {
  it('create sends corrective in the body', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(JSON.stringify({ id: 'a1' }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.answers.create({ question: 'q', collection_id: 'c1', corrective: true });
    expect(JSON.parse(body as string)).toMatchObject({ corrective: true });
  });
});

describe('Answers strategy (M23)', () => {
  it('create sends strategy in the body', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(JSON.stringify({ id: 'a1' }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.answers.create({ question: 'q', collection_id: 'c1', strategy: 'graph' });
    expect(JSON.parse(body as string)).toMatchObject({ strategy: 'graph' });
  });

  it('stream sends strategy in the body', async () => {
    let body: unknown;
    const fetch: FetchLike = async (_u, init) => {
      body = init?.body;
      return new Response(sseBody([DELTA, DONE]), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    for await (const _d of c.answers.stream({ question: 'q', collection_id: 'c1', strategy: 'graph' })) void _d;
    expect(JSON.parse(body as string)).toMatchObject({ strategy: 'graph' });
  });
});
