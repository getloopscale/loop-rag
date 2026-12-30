/**
 * M23 T1.2 — the SSE answer route forwards `strategy` to pipeline.answerStream and,
 * under the graph→vector fallback (retrieval fully resolved before the first token),
 * emits a clean ordered delta*→done sequence with NO error frame (D3). The real
 * graph→vector fallback is proven by M22 retriever-selection.test.ts + dogfood s016;
 * here we prove the streaming pump does not corrupt the stream and honors the selector.
 */
import type { AnswerDelta, AnswerOptions, Pipeline } from 'looprag-core/pipeline';
import { describe, expect, it, vi } from 'vitest';

import {
  answersStreamRouteDefs,
  pumpAnswerStream,
  type AnswerStreamRequest,
  type SSEWriter,
} from './answers-stream.js';

const CITATIONS: AnswerDelta = { type: 'citations', citations: [], retrieved_chunks: [] };
const DELTA: AnswerDelta = { type: 'delta', text: 'hello' };
const DONE: AnswerDelta = { type: 'done', outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };

/** Pipeline stub whose answerStream records the options it was called with. */
function capturingPipeline(deltas: AnswerDelta[]): {
  pipeline: Pick<Pipeline, 'answerStream'>;
  opts: () => AnswerOptions | undefined;
} {
  let captured: AnswerOptions | undefined;
  const pipeline = {
    async *answerStream(_q: string, o?: AnswerOptions) {
      captured = o;
      for (const d of deltas) yield d;
    },
  } as unknown as Pick<Pipeline, 'answerStream'>;
  return { pipeline, opts: () => captured };
}

function fakeWriter(): { writer: SSEWriter; frames: { event?: string; data: string }[] } {
  const frames: { event?: string; data: string }[] = [];
  const writer: SSEWriter = {
    get aborted() {
      return false;
    },
    onAbort: vi.fn(),
    writeSSE(message) {
      frames.push(message);
      return Promise.resolve();
    },
  };
  return { writer, frames };
}

describe('pumpAnswerStream — strategy (M23 T1.2)', () => {
  it('forwards strategy to pipeline.answerStream', async () => {
    const { pipeline, opts } = capturingPipeline([CITATIONS, DELTA, DONE]);
    const { writer } = fakeWriter();
    const req: AnswerStreamRequest = { question: 'q', top_k: 5, collection_id: 'col_x', strategy: 'hybrid' };
    await pumpAnswerStream(writer, pipeline, req);
    expect(opts()?.strategy).toBe('hybrid');
  });

  it('asks for further searches that also match words', async () => {
    const { pipeline, opts } = capturingPipeline([CITATIONS, DELTA, DONE]);
    const { writer } = fakeWriter();
    await pumpAnswerStream(writer, pipeline, { question: 'q', top_k: 5, collection_id: 'col_x' });
    expect(opts()?.further_strategy).toBe('hybrid');
  });

  it('emits a clean ordered sequence with no error frame (fail-closed never corrupts the stream)', async () => {
    // The dispatcher (graph→vector fallback) resolves retrieval BEFORE the first
    // delta (answerStreamImpl awaits correctiveRetrieve); the pump then streams a
    // clean citations→delta→done sequence — no 'error' frame, correct order.
    const { pipeline } = capturingPipeline([CITATIONS, DELTA, DONE]);
    const { writer, frames } = fakeWriter();
    const req: AnswerStreamRequest = { question: 'q', top_k: 5, collection_id: 'col_x', strategy: 'hybrid' };
    await pumpAnswerStream(writer, pipeline, req);
    expect(frames.map((f) => f.event)).toEqual(['citations', 'delta', 'done']);
    expect(frames.some((f) => f.event === 'error')).toBe(false);
  });

  // Drift guard: the streaming OpenAPI enum is an INDEPENDENT declaration (it cannot
  // import RetrievalStrategySchema), so it must be asserted to reject the removals too.
  it('the streaming OpenAPI route schema rejects the removed strategies (no enum drift)', () => {
    const schema = (answersStreamRouteDefs[0] as { request: { body: { content: Record<string, { schema: { safeParse: (v: unknown) => { success: boolean } } }> } } })
      .request.body.content['application/json']!.schema;
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'graph' }).success).toBe(false);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'global' }).success).toBe(false);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'hybrid' }).success).toBe(true);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'ftp' }).success).toBe(false);
  });
});
