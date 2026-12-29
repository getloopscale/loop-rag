/**
 * R3.3 — Streaming answer pipeline.
 *
 * Composes query → buildMessages → llmProvider.generateStream →
 * yield deltas → extractCitations on accumulated text → yield citations → done.
 *
 * The first words are held back while they can still be the refusal of the prompt, because the reader
 * gets that one in the language of the question. An answer from passages that the model did not choose
 * is held back as a whole, because it is checked against the question first.
 */
import { makeId } from 'looprag-contract/_shared';
import type { Confidence } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';

import type { GenerateOptions } from '../llm-providers/types.js';

import { answersTheQuestion } from './_internal/answer-check.js';
import { extractCitations } from './_internal/citations.js';
import { correctiveRetrieve } from './_internal/corrective-retrieve.js';
import { gatherEvidence } from './_internal/evidence.js';
import { buildMessages, REFUSAL_ANSWER } from './_internal/prompt.js';
import { isRefusal, mayBeRefusal, refusalFor } from './_internal/refusal.js';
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

  const found = await correctiveRetrieve(deps, question, opts);
  if (found.length === 0) {
    yield { type: 'delta', text: refusalFor(question) };
    yield { type: 'citations', citations: [], retrieved_chunks: [] };
    yield { type: 'done', id: ansId, trace_id: traceId, created_at: createdAt, outcome: 'no_evidence' };
    return;
  }
  const generateOpts: GenerateOptions = {};
  if (opts.model !== undefined) generateOpts.model = opts.model;
  if (opts.temperature !== undefined) generateOpts.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) generateOpts.maxTokens = opts.maxTokens;
  if (opts.signal !== undefined) generateOpts.signal = opts.signal;
  if (opts.workspaceId !== undefined) generateOpts.workspaceId = opts.workspaceId;

  const { attempts } = await gatherEvidence(deps, question, found, opts, generateOpts);
  let chunks = attempts[0]!.passages;
  let shortIdMap = new Map<string, ScoredChunk>();
  let fullText = '';
  let shown = 0;

  for (const attempt of attempts) {
    chunks = attempt.passages;
    const built = buildMessages(question, chunks);
    shortIdMap = built.shortIdMap;
    fullText = '';
    for await (const delta of deps.llmProvider.generateStream(built.messages, generateOpts)) {
      if (delta.text !== '') {
        fullText += delta.text;
        if (attempt.unchosen || (shown === 0 && mayBeRefusal(fullText))) continue;
        yield { type: 'delta', text: fullText.slice(shown) };
        shown = fullText.length;
      }
    }
    if (attempt.unchosen && !isRefusal(fullText)) {
      const check = await answersTheQuestion(deps.llmProvider, question, fullText, chunks, shortIdMap, generateOpts);
      if (!check.same) fullText = REFUSAL_ANSWER;
    }
    // What the reader already saw cannot be taken back.
    if (shown > 0 || !isRefusal(fullText)) break;
  }
  const refused = isRefusal(fullText);
  if (refused && shown === 0) yield { type: 'delta', text: refusalFor(question) };
  else if (shown < fullText.length) yield { type: 'delta', text: fullText.slice(shown) };

  // Post-stream: extract citations from accumulated text
  const citations = extractCitations(fullText, shortIdMap);
  yield { type: 'citations', citations, retrieved_chunks: refused ? found : chunks };

  // M0 self-rag-self-check: grade groundedness on the accumulated text and report
  // it in the `done` delta. No regen in streaming (the stream is already
  // delivered — ADR D2). Fail-soft (ADR D3): a grader error omits confidence.
  let confidence: Confidence | undefined;
  if (opts.self_check === true && deps.grader !== undefined && !refused) {
    // v9-M3 review F-wire-3: the tenant rides into the critique call too. Without it the
    // grader resolved the shared `openai:__unknown__` circuit while the completion above
    // resolved a per-workspace one, so one noisy tenant could open the shared circuit and
    // deny grading to every other — ADR D2's counter-example.
    const gradeOpts = {
      question,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
    };
    try {
      confidence = (await deps.grader.gradeGroundedness(fullText, chunks, gradeOpts))
        ? 'high'
        : 'low';
    } catch (graderErr) {
      // Re-throw abort (the caller cancelled); fail-soft only on grader failure.
      if (graderErr instanceof Error && graderErr.name === 'AbortError') throw graderErr;
      // fail-soft: omit confidence.
    }
  }

  yield {
    type: 'done',
    id: ansId,
    trace_id: traceId,
    created_at: createdAt,
    outcome: refused ? 'no_evidence' : 'answered',
    ...(confidence !== undefined ? { confidence } : {}),
  };
}
