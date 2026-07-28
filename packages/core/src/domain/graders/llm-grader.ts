/**
 * LLM-backed groundedness grader (M0, ADR D1).
 *
 * Reuses the existing `LlmProvider.generate()` (no port expansion, zero new
 * deps): asks the LLM the verbatim Self-RAG groundedness question and parses a
 * binary yes/no from the reply. An ungradeable reply raises `GraderError` (the
 * caller fail-softs per ADR D3).
 *
 * Prompt adopted verbatim from the discovery blueprint § T3-b
 * (.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb).
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { GenerateOptions, LlmProvider, Message } from '../llm-providers/types.js';

import { GraderError, type GradeOptions, type Grader } from './types.js';

/** Verbatim groundedness grader prompt (blueprint § T3-b) + an output directive. */
export const GROUNDEDNESS_SYSTEM_PROMPT =
  'You are a grader assessing whether an LLM generation is grounded in / supported by a set of retrieved facts. ' +
  "Give a binary score 'yes' or 'no'. 'Yes' means that the answer is grounded in / supported by the set of facts. " +
  "Respond with only the single word 'yes' or 'no'.";

/** Verbatim CRAG relevance grader prompt (blueprint § T3-a) + an output directive. */
export const RELEVANCE_SYSTEM_PROMPT =
  'You are a grader assessing relevance of retrieved documents to a user question. ' +
  'If the documents contain keyword(s) or semantic meaning related to the question, grade them as relevant. ' +
  "Give a binary score 'yes' or 'no' to indicate whether the documents are relevant to the question. " +
  "Respond with only the single word 'yes' or 'no'.";

function facts(chunks: readonly ScoredChunk[]): string {
  return chunks.map((c) => c.text).join('\n\n');
}

/** Parse a binary yes/no verdict. Prefers a verdict anchored at the START of the
 * reply (the prompt asks for "only the single word yes or no"); falls back to the
 * first standalone token only if there is no leading verdict — this avoids a
 * mis-parse when a verbose reply buries the real verdict after other yes/no words
 * (e.g. "the answer says yes but is not grounded: no"). */
function parseBinary(text: string): boolean | null {
  const m = /^\W*(yes|no)\b/i.exec(text) ?? /\b(yes|no)\b/i.exec(text);
  if (m === null) return null;
  return m[1]!.toLowerCase() === 'yes';
}

/**
 * Per-call options forwarded to the LLM (v9-M3 review F-wire-3).
 *
 * `workspaceId` is what makes the grader resolve the SAME per-`(provider, workspace)`
 * circuit as the completion it grades. Omitted keys stay OMITTED rather than becoming
 * `undefined`: a literal `workspaceId: undefined` would be a real circuit under a fake
 * key once `exactOptionalPropertyTypes` stops guarding the call site.
 */
function generateOptsFrom(opts: GradeOptions): GenerateOptions {
  return {
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
  };
}

/** Build a groundedness grader backed by an `LlmProvider`. */
export function createLlmGrader(llmProvider: LlmProvider): Grader {
  return {
    async gradeGroundedness(
      answer: string,
      chunks: readonly ScoredChunk[],
      opts: GradeOptions = {},
    ): Promise<boolean> {
      // EC: an answer cannot be grounded in an empty fact set — no LLM call.
      if (chunks.length === 0) return false;

      const messages: Message[] = [
        { role: 'system', content: GROUNDEDNESS_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Set of facts:\n\n${facts(chunks)}\n\nLLM generation: ${answer}`,
        },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const verdict = parseBinary(result.text);
      if (verdict === null) {
        throw new GraderError(`ungradeable grader reply: ${result.text.slice(0, 80)}`);
      }
      return verdict;
    },

    async gradeRelevance(
      question: string,
      chunks: readonly ScoredChunk[],
      opts: GradeOptions = {},
    ): Promise<boolean> {
      // EC: empty retrieval cannot be relevant — no LLM call.
      if (chunks.length === 0) return false;

      const messages: Message[] = [
        { role: 'system', content: RELEVANCE_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Question: ${question}\n\nRetrieved documents:\n\n${facts(chunks)}`,
        },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const verdict = parseBinary(result.text);
      if (verdict === null) {
        throw new GraderError(`ungradeable relevance reply: ${result.text.slice(0, 80)}`);
      }
      return verdict;
    },
  };
}
