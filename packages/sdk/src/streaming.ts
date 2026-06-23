/**
 * SSE streaming for `@usetheo/rag-sdk` (plan r4-sdk-typescript T3.1, ADR D5).
 *
 * Parses the API's `event: delta|citations|done|error` framing (rc.33
 * `/v1/answers/stream`) into a typed `AsyncIterable<AnswerDelta>`. Terminates on
 * `done`; throws `RagStreamError` on `error`; releases the body reader on abort
 * or break so no HTTP connection leaks (EC-2 / cancellation propagation).
 */
import { errorFromResponse, RagStreamError, RagUserAbortError, type ApiErrorBody } from './errors.js';
import type { AnswerDelta } from './types.js';

function isAbort(e: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return e instanceof Error && e.name === 'AbortError';
}

interface SseMessage {
  readonly event: string;
  readonly data: string;
}

/** Split a buffer into complete SSE frames (separated by a blank line); returns the unparsed tail. */
function splitFrames(buffer: string): { frames: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  return { frames: parts.filter((f) => f.trim() !== ''), rest };
}

/** Parse one SSE frame's `event:`/`data:` lines. */
function parseFrame(frame: string): SseMessage {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }
  return { event, data: dataLines.join('\n') };
}

async function safeJson(res: Response): Promise<ApiErrorBody | undefined> {
  try {
    const text = await res.text();
    return text.trim() === '' ? undefined : (JSON.parse(text) as ApiErrorBody);
  } catch {
    return undefined;
  }
}

/**
 * Yield typed deltas from an SSE `Response`. The caller passes the already-fetched
 * response; a non-2xx (pre-stream) failure throws the typed error BEFORE any read
 * (EC-3), and a null body terminates cleanly (EC-6).
 */
export async function* streamSSE(res: Response, signal?: AbortSignal): AsyncIterable<AnswerDelta> {
  if (!res.ok) throw errorFromResponse(res.status, await safeJson(res), res.headers); // EC-3
  if (res.body == null) return; // EC-6
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let result: { value?: Uint8Array; done: boolean };
      try {
        result = (await reader.read()) as { value?: Uint8Array; done: boolean };
      } catch (e) {
        if (isAbort(e, signal)) throw new RagUserAbortError();
        throw e;
      }
      if (result.done) break;
      const value = result.value;
      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = splitFrames(buffer);
      buffer = rest;
      for (const frame of frames) {
        const msg = parseFrame(frame);
        if (msg.event === 'error') {
          const body = ((): ApiErrorBody | undefined => {
            try {
              return JSON.parse(msg.data) as ApiErrorBody;
            } catch {
              return { error: msg.data };
            }
          })();
          throw new RagStreamError(res.status, body, res.headers);
        }
        if (msg.data === '') continue;
        const delta = JSON.parse(msg.data) as AnswerDelta;
        yield delta;
        if (msg.event === 'done' || delta.type === 'done') return;
      }
    }
  } finally {
    // Cancel the reader so an aborted/broken iteration never leaks the connection.
    // `cancel()` both cancels the underlying stream and releases the lock.
    await reader.cancel().catch(() => undefined);
  }
}
