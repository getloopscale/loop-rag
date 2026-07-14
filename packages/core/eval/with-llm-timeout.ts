/**
 * ROADMAP-v8 harness-hardening — eval-only per-request LLM timeout decorator.
 *
 * The v8-scale eval's `communityReportsStage` makes O(communities) LLM
 * report-generation calls with NO per-request timeout. A single slow/hanging
 * OpenAI request stalls the whole ingest indefinitely (observed: node proc at
 * 0% CPU blocked on network I/O, reports table not growing). This decorator
 * caps EACH `generate` call at `timeoutMs` via an AbortController-backed signal.
 *
 * BEHAVIOR CHOICE — THROW on timeout (do NOT swallow):
 *   `community-reports-stage.ts` already wraps its per-community `generate` call
 *   in a try/catch (lines 83-96) that `continue`s on ANY error, isolating a
 *   single community's failure from the whole ingest. The underlying OpenAI
 *   provider re-throws AbortError UNWRAPPED (`openai-llm-provider.ts:129`), so a
 *   timeout surfaces as AbortError, the stage catches it, skips exactly that one
 *   community, and the loop proceeds. Because the stage ALREADY isolates
 *   per-community `generate` errors, adding a swallow-and-fallback here would be
 *   redundant complexity (Rule 10 KISS / Rule 11 YAGNI). We let it throw.
 *
 * DIP: this is a pure decorator over the `LlmProvider` interface (eval-only —
 * lives under `eval/`, never imported by production `src/`). It does NOT touch
 * the shared production stages' logic; the eval orchestrator wraps the provider
 * before handing it to the ingest.
 *
 * Native primitives only (parsimony ladder rung 3 — no new npm deps):
 *   - `AbortController` / `AbortSignal` (Node 18+),
 *   - `AbortSignal.any([...])` to combine a caller-provided signal with the
 *     timeout signal (whichever aborts first wins).
 */
import type {
  GenerateOptions,
  LlmProvider,
  Message,
} from '../src/domain/llm-providers/index.js';

/**
 * Wrap `inner` so every `generate` call aborts after `timeoutMs`. A
 * caller-provided `opts.signal` is HONORED — it is combined with the timeout
 * signal via `AbortSignal.any`, so aborting for either reason cancels the call.
 * The timeout timer is always cleared in a `finally`, so a fast success never
 * leaks a pending timer.
 *
 * `generateStream` / `dispose` are forwarded untouched — the eval only uses
 * `generate`, and re-implementing streaming timeout would be YAGNI.
 */
export function withLlmTimeout(inner: LlmProvider, timeoutMs: number): LlmProvider {
  return {
    ...inner,
    generate(messages: Message[], opts?: GenerateOptions) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      // Combine the caller's signal (if any) with the timeout signal — either
      // one aborting cancels the underlying call.
      const signal =
        opts?.signal === undefined
          ? controller.signal
          : AbortSignal.any([opts.signal, controller.signal]);
      return inner
        .generate(messages, { ...opts, signal })
        .finally(() => clearTimeout(timer));
    },
  };
}
