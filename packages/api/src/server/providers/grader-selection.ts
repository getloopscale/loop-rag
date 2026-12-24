/**
 * M0 self-rag-self-check T3.1 — shared Grader selection helper.
 * Mirrors `reranker-selection.ts` at the role level.
 *
 * Selection rule (ADR D1):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else: an LLM-backed groundedness grader reusing the SAME `LlmProvider`
 *      already selected for answer generation (zero new deps).
 *
 * Pure selection, no side-effects. The grader is only invoked when a request
 * sets `self_check=true`; with the deterministic stub LLM provider it fail-softs
 * (the stub won't emit yes/no) — tests inject an explicit stub grader.
 */
import { createLlmGrader, OPENAI_GROUNDEDNESS_MODEL } from 'looprag-core/graders';
import type { Grader } from 'looprag-core/graders';
import type { LlmProvider } from 'looprag-core/llm-providers';

import { selectsAnthropic } from './llm-provider-selection.js';

export interface SelectGraderOptions {
  /** Explicit Grader injection (test seam). Wins over the default. */
  readonly explicit?: Grader;
  /** The LlmProvider the default grader reuses. Required when no explicit grader. */
  readonly llmProvider?: LlmProvider;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

export function selectGrader(opts: SelectGraderOptions = {}): Grader | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  if (opts.llmProvider === undefined) return undefined;
  const env = opts.env ?? process.env;
  // `||`: a chart renders an unset value as an empty string.
  const groundednessModel =
    env['LOOPRAG_GRADER_MODEL'] || (selectsAnthropic(env) ? undefined : OPENAI_GROUNDEDNESS_MODEL);
  return createLlmGrader(opts.llmProvider, groundednessModel ? { groundednessModel } : {});
}
