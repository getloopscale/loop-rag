/**
 * Answer pipeline — composes query → buildMessages → llmProvider.generate
 * → extractCitations → R0.1 Answer envelope.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.4 + ADRs D1 + D3 + ECs:
 *  - Goal SMART (c): `answer().citations[0].chunk_id === retrievedChunks[0].id`
 *    when LLM follows marker discipline (stub provider does verbatim;
 *    openai provider follows system prompt instruction from T2.2).
 *  - EC-4 absorbed: when LLM emits ZERO markers in a non-empty corpus
 *    (compliance failure), `extractCitations` returns `[]` — answer
 *    returns valid R0.1 Answer with `citations: []` and NO throw.
 *  - EC-9 absorbed: trace_id uses `makeId('trc')` (3-char prefix within
 *    R0.1 IdSchema range 2-4); belt-and-suspenders via
 *    `AnswerSchema.parse()` at the boundary catches any malformed ID.
 *  - Error layering: `LlmProviderError` + `PipelineError` propagate
 *    UNWRAPPED so caller can inspect; other errors wrap in PipelineError.
 */

import { makeId } from '../../contract/_shared/id.js';
import type { Answer } from '../../contract/answer/answer.js';
import { AnswerSchema } from '../../contract/answer/answer.js';
import type { GenerateOptions } from '../llm-providers/types.js';

import { extractCitations } from './_internal/citations.js';
import { buildMessages } from './_internal/prompt.js';
import { queryImpl } from './query.js';
import { PipelineError } from './types.js';
import type { AnswerOptions, PipelineDeps } from './types.js';

export async function answerImpl(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): Promise<Answer> {
  const ansId = makeId('ans');
  const traceId = makeId('trc');
  const createdAt = new Date().toISOString();

  try {
    const chunks = await queryImpl(deps, question, opts);
    const { messages, shortIdMap } = buildMessages(question, chunks);

    const generateOpts: GenerateOptions = {};
    if (opts.model !== undefined) generateOpts.model = opts.model;
    if (opts.temperature !== undefined) generateOpts.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) generateOpts.maxTokens = opts.maxTokens;
    if (opts.signal !== undefined) generateOpts.signal = opts.signal;

    const llmResult = await deps.llmProvider.generate(messages, generateOpts);
    // EC-4 absorbed: when LLM emits no markers, citations is []; no throw.
    const citations = extractCitations(llmResult.text, shortIdMap);

    const answer: Answer = {
      id: ansId,
      status: 'completed',
      answer: llmResult.text,
      citations,
      retrieved_chunks: chunks,
      trace_id: traceId,
      created_at: createdAt,
      updated_at: createdAt,
    };
    // Belt-and-suspenders: validate against R0.1 schema at the boundary
    // (defense-in-depth per Inquebrável Rule 8 + EC-9 trace_id format
    // belt-and-suspenders).
    return AnswerSchema.parse(answer);
  } catch (e) {
    // R4.1.5 /review pass-1 F-dom-dp-1/2 absorption — allowlist extended
    // to pass through `EmbedderError` + `RetrieverError` unwrapped so api
    // consumers can map them to typed HTTP status codes (handlers/answers.ts
    // ADR D3 mandate: EmbedderError → 503 embedder_unavailable + Retry-After;
    // RetrieverError → 503/422 via infra classifier). Without this, the api
    // sees only `PipelineError` and returns 422 `answer_failed` for what is
    // genuinely a 503 transient embedder/pgvector failure — wrong status
    // code, lost retry hint. Closes /review pass-1 HIGH cluster.
    if (
      e instanceof Error &&
      (e.name === 'PipelineError' ||
        e.name === 'LlmProviderError' ||
        e.name === 'EmbedderError' ||
        e.name === 'RetrieverError')
    ) {
      throw e;
    }
    throw new PipelineError('answer pipeline failed', e, { question, ansId });
  }
}
