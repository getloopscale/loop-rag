/**
 * LLM-backed query rewriter (M1, CRAG transform_query). Reuses the existing
 * `LlmProvider.generate()` — zero new deps. Prompt adapted from the discovery
 * blueprint § T1 (.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb
 * transform_query node + llama-index DEFAULT_TRANSFORM_QUERY_TEMPLATE).
 */
import type { LlmProvider, Message } from '../llm-providers/types.js';

import { QueryRewriterError, type QueryRewriter, type RewriteOptions } from './types.js';

/** transform_query prompt — reformulate for retrieval, preserve intent, output only the question. */
export const TRANSFORM_QUERY_SYSTEM_PROMPT =
  'You are a query rewriter that improves a question for document retrieval. ' +
  "Look at the input and reason about the underlying semantic intent, then produce an improved question. " +
  'Preserve the user intent. Respond with ONLY the rewritten question, no preamble.';

/** Build a query rewriter backed by an `LlmProvider`. */
export function createLlmQueryRewriter(llmProvider: LlmProvider): QueryRewriter {
  return {
    async rewrite(question: string, opts: RewriteOptions = {}): Promise<string> {
      const messages: Message[] = [
        { role: 'system', content: TRANSFORM_QUERY_SYSTEM_PROMPT },
        { role: 'user', content: question },
      ];
      // v9-M3 review F-wire-3: the tenant rides along so the rewrite resolves the same
      // per-`(provider, workspace)` circuit as the completion it serves, not the shared
      // `openai:__unknown__` one that any single noisy tenant can open.
      const result = await llmProvider.generate(messages, {
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
      });
      const rewritten = result.text.trim();
      if (rewritten === '') {
        throw new QueryRewriterError('empty rewrite from LLM');
      }
      return rewritten;
    },
  };
}
