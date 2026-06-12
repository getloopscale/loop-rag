/**
 * R3.3 — Streaming answer pipeline.
 *
 * Composes query → buildMessages → llmProvider.generateStream →
 * yield deltas → extractCitations on accumulated text → yield citations → done.
 */
import { makeId } from '../../contract/_shared/id.js';
import type { GenerateOptions } from '../llm-providers/types.js';

import { extractCitations } from './_internal/citations.js';
import { buildMessages } from './_internal/prompt.js';
import { queryImpl } from './query.js';
import { PipelineError } from './types.js';
import type { AnswerDelta, AnswerOptions, PipelineDeps } from './types.js';

export async function* answerStreamImpl(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): AsyncIterable<AnswerDelta> {
  const ansId = makeId('ans');
  const traceId = makeId('trc');
  const createdAt = new Date().toISOString();

  if (deps.llmProvider.generateStream === undefined) {
    throw new PipelineError('LLM provider does not support streaming', null, {
      question,
    });
  }

  const chunks = await queryImpl(deps, question, opts);
  const { messages, shortIdMap } = buildMessages(question, chunks);

  const generateOpts: GenerateOptions = {};
  if (opts.model !== undefined) generateOpts.model = opts.model;
  if (opts.temperature !== undefined) generateOpts.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) generateOpts.maxTokens = opts.maxTokens;
  if (opts.signal !== undefined) generateOpts.signal = opts.signal;

  let fullText = '';

  for await (const delta of deps.llmProvider.generateStream(messages, generateOpts)) {
    if (delta.text !== '') {
      fullText += delta.text;
      yield { type: 'delta', text: delta.text };
    }
  }

  // Post-stream: extract citations from accumulated text
  const citations = extractCitations(fullText, shortIdMap);
  yield { type: 'citations', citations, retrieved_chunks: chunks };
  yield { type: 'done', id: ansId, trace_id: traceId, created_at: createdAt };
}
