/** Answers resource (`/v1/answers`, `/v1/answers/stream`) — T2.2 + T3.1 (ADR D5). */
import type { Answer } from 'looprag-contract/answer';

import { APIResource } from '../resource.js';
import { streamSSE } from '../streaming.js';
import type { AnswerDelta, AnswerParams } from '../types.js';

export class Answers extends APIResource {
  /** Synchronous RAG answer. Not retried (non-idempotent generation). */
  create(params: AnswerParams): Promise<Answer> {
    return this.client.post<Answer>('/v1/answers', { body: params });
  }

  /** Says whether an answer helped. Only the person who asked can, and only when the workspace keeps its questions. */
  async rate(id: string, feedback: { readonly helpful: boolean }): Promise<void> {
    await this.client.post<void>(`/v1/answers/${encodeURIComponent(id)}/feedback`, { body: feedback });
  }

  /**
   * Streaming RAG answer over SSE. Yields `delta`* → `citations` → `done`.
   * Pass `signal` to cancel: aborting closes the body (server cost-control,
   * rc.33). Does NOT retry mid-stream (EC-7); a pre-200 failure throws a typed
   * error the caller may retry by re-invoking.
   */
  async *stream(params: AnswerParams, opts?: { signal?: AbortSignal }): AsyncIterable<AnswerDelta> {
    const reqOpts = {
      body: params,
      headers: { Accept: 'text/event-stream' },
      ...(opts?.signal ? { signal: opts.signal } : {}),
      // v9-M3 T0.3 — opt OUT of the client's default per-request timeout. An SSE
      // answer is long-lived by design; a per-request ceiling would truncate a
      // perfectly healthy stream mid-token. Caller-supplied `signal` above still
      // cancels, so this removes the automatic bound, not the ability to cancel.
      timeoutMs: null,
    };
    const { url, init } = this.client.buildRequest('POST', '/v1/answers/stream', reqOpts);
    const res = await this.client.fetch(url, init);
    yield* streamSSE(res, opts?.signal);
  }
}
