/** Answers resource (`/v1/answers`, `/v1/answers/stream`) — T2.2 + T3.1 (ADR D5). */
import type { Answer, CreateAnswerParams } from '@usetheo/rag/contract/answer';

import { APIResource } from '../resource.js';
import { streamSSE } from '../streaming.js';
import type { AnswerDelta } from '../types.js';

export class Answers extends APIResource {
  /** Synchronous RAG answer. Not retried (non-idempotent generation). */
  create(params: CreateAnswerParams): Promise<Answer> {
    return this.client.post<Answer>('/v1/answers', { body: params });
  }

  /**
   * Streaming RAG answer over SSE. Yields `delta`* → `citations` → `done`.
   * Pass `signal` to cancel: aborting closes the body (server cost-control,
   * rc.33). Does NOT retry mid-stream (EC-7); a pre-200 failure throws a typed
   * error the caller may retry by re-invoking.
   */
  async *stream(params: CreateAnswerParams, opts?: { signal?: AbortSignal }): AsyncIterable<AnswerDelta> {
    const reqOpts = {
      body: params,
      headers: { Accept: 'text/event-stream' },
      ...(opts?.signal ? { signal: opts.signal } : {}),
    };
    const { url, init } = this.client.buildRequest('POST', '/v1/answers/stream', reqOpts);
    const res = await this.client.fetch(url, init);
    yield* streamSSE(res, opts?.signal);
  }
}
