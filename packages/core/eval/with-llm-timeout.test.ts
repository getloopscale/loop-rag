/**
 * ROADMAP-v8 harness-hardening — unit test for the eval-only per-request LLM
 * timeout decorator (`withLlmTimeout`).
 *
 * The v8-scale eval's `communityReportsStage` makes O(communities) LLM report
 * calls with NO per-request timeout, so a single hanging OpenAI request stalls
 * the whole ingest indefinitely. This decorator caps each `generate` at
 * `timeoutMs` via an AbortController-backed signal.
 *
 * Behavior choice — THROW on timeout (do NOT swallow): community-reports-stage.ts
 * (lines 83-96) already wraps the per-community `generate` call in a try/catch
 * that `continue`s on ANY error, isolating per-community failures. A timeout that
 * throws AbortError is caught there and skips exactly one community, so the loop
 * proceeds. Swallowing + returning a fallback would be redundant complexity
 * (Rule 10 KISS) — we let the underlying OpenAI provider's UNWRAPPED AbortError
 * propagate.
 *
 * Deterministic: uses a tiny real timeout (50ms) + a never-resolving fake inner
 * provider, so the test settles within ~timeoutMs and never touches the network.
 */
import { describe, expect, it, vi } from 'vitest';

import type {
  GenerateOptions,
  LlmProvider,
  LlmResponse,
  Message,
} from '../src/domain/llm-providers/index.js';

import { withLlmTimeout } from './with-llm-timeout.js';

const MESSAGES: Message[] = [{ role: 'user', content: 'hi' }];

/** An inner provider whose `generate` NEVER resolves unless its signal aborts. */
function neverResolvingProvider(): { provider: LlmProvider; abortedWith: () => boolean } {
  let aborted = false;
  const provider: LlmProvider = {
    generate(_messages: Message[], opts?: GenerateOptions): Promise<LlmResponse> {
      return new Promise((_resolve, reject) => {
        // Mirror the real OpenAI provider: on abort, reject UNWRAPPED with AbortError.
        opts?.signal?.addEventListener('abort', () => {
          aborted = true;
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    },
  };
  return { provider, abortedWith: () => aborted };
}

describe('withLlmTimeout', () => {
  it('aborts a hanging generate within the timeout (throws AbortError, never hangs)', async () => {
    // Arrange — an inner provider that would hang forever, wrapped at 50ms.
    const { provider, abortedWith } = neverResolvingProvider();
    const wrapped = withLlmTimeout(provider, 50);

    // Act + Assert — the call settles (rejects) within ~timeoutMs instead of hanging.
    const start = Date.now();
    await expect(wrapped.generate(MESSAGES)).rejects.toMatchObject({ name: 'AbortError' });
    const elapsed = Date.now() - start;

    expect(abortedWith()).toBe(true);
    // Bounded: settles well before a 5s test would call "hang". Generous ceiling.
    expect(elapsed).toBeLessThan(1000);
  });

  it('passes a fast generate through unchanged', async () => {
    // Arrange — a fast inner provider that resolves immediately.
    const response: LlmResponse = { text: 'ok', finishReason: 'stop' };
    const generateMock = vi.fn().mockResolvedValue(response);
    const inner: LlmProvider = { generate: generateMock };
    const wrapped = withLlmTimeout(inner, 50);

    // Act
    const out = await wrapped.generate(MESSAGES, { temperature: 0.1 });

    // Assert — response is returned verbatim and inner saw the caller opts.
    expect(out).toEqual(response);
    expect(generateMock).toHaveBeenCalledOnce();
  });

  it('honors a caller-provided AbortSignal (aborts even before the timeout)', async () => {
    // Arrange — inner that hangs unless aborted; a caller signal we control.
    const { provider, abortedWith } = neverResolvingProvider();
    const wrapped = withLlmTimeout(provider, 10_000); // long timeout — the caller aborts first
    const controller = new AbortController();

    // Act — start the call, then abort via the caller's signal.
    const pending = wrapped.generate(MESSAGES, { signal: controller.signal });
    controller.abort();

    // Assert — aborts promptly from the caller's signal, not the (long) timeout.
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortedWith()).toBe(true);
  });

  it('does not leak the timer after a fast success (timer cleared in finally)', async () => {
    // Arrange — spy on clearTimeout to prove the finally-clause runs.
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const inner: LlmProvider = {
      generate: vi.fn().mockResolvedValue({ text: 'ok', finishReason: 'stop' } satisfies LlmResponse),
    };
    const wrapped = withLlmTimeout(inner, 5000);

    // Act
    await wrapped.generate(MESSAGES);

    // Assert — the timeout timer was cleared even though it never fired.
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });
});
