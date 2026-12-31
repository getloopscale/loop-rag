/**
 * R3.3 — Streaming answer pipeline.
 *
 * Composes query → buildMessages → llmProvider.generateStream →
 * yield deltas → extractCitations on accumulated text → yield citations → done.
 *
 * The first words are held back while they can still be the refusal of the prompt, because the reader
 * gets that one in the language of the question.
 */
import { makeId } from 'looprag-contract/_shared';
import type { Confidence } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';

import type { GenerateOptions } from '../llm-providers/types.js';

import { extractCitations } from './_internal/citations.js';
import { correctiveRetrieve } from './_internal/corrective-retrieve.js';
import { closest, firstSearch, gatherEvidence, withModel } from './_internal/evidence.js';
import { buildMessages } from './_internal/prompt.js';
import { isRefusal, mayBeRefusal, refusalFor } from './_internal/refusal.js';
import { standaloneQuestion } from './_internal/standalone-question.js';
import { PipelineError } from './types.js';
import type { AnswerDelta, AnswerOptions, PipelineDeps } from './types.js';

export async function* answerStreamImpl(
  deps: PipelineDeps,
  asked: string,
  opts: AnswerOptions = {},
): AsyncIterable<AnswerDelta> {
  const ansId = makeId('ans');
  const traceId = makeId('trc');
  const createdAt = new Date().toISOString();

  if (deps.llmProvider.generateStream === undefined) {
    throw new PipelineError('LLM provider does not support streaming', null, { ansId });
  }

  const generateOpts: GenerateOptions = {};
  if (opts.model !== undefined) generateOpts.model = opts.model;
  if (opts.temperature !== undefined) generateOpts.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) generateOpts.maxTokens = opts.maxTokens;
  if (opts.signal !== undefined) generateOpts.signal = opts.signal;
  if (opts.workspaceId !== undefined) generateOpts.workspaceId = opts.workspaceId;

  const { question, searched } = await standaloneQuestion(deps, asked, opts, generateOpts);
  const about = searched === undefined ? {} : { searched_question: searched };
  const found = await correctiveRetrieve(deps, question, firstSearch(opts));
  if (found.length === 0) {
    yield { type: 'delta', text: refusalFor(question) };
    yield { type: 'citations', citations: [], retrieved_chunks: [] };
    yield { type: 'done', id: ansId, trace_id: traceId, created_at: createdAt, outcome: 'no_evidence', has_sources: false, ...about };
    return;
  }
  const { attempts } = await gatherEvidence(deps, question, found, opts, withModel(generateOpts, deps.models?.choose));
  let chunks = attempts[0]!;
  let shortIdMap = new Map<string, ScoredChunk>();
  let fullText = '';
  let shown = 0;

  for (const attempt of attempts) {
    chunks = attempt;
    const built = buildMessages(question, attempt, { showGaps: deps.trials?.has('ordered') === true });
    shortIdMap = built.shortIdMap;
    fullText = '';
    for await (const delta of deps.llmProvider.generateStream(built.messages, withModel(generateOpts, deps.models?.write))) {
      if (delta.text !== '') {
        fullText += delta.text;
        if (shown === 0 && mayBeRefusal(fullText)) continue;
        yield { type: 'delta', text: fullText.slice(shown) };
        shown = fullText.length;
      }
    }
    // What the reader already saw cannot be taken back.
    if (shown > 0 || !isRefusal(fullText)) break;
  }
  const refused = isRefusal(fullText);
  if (refused && shown === 0) yield { type: 'delta', text: refusalFor(question) };
  else if (shown < fullText.length) yield { type: 'delta', text: fullText.slice(shown) };

  // Post-stream: extract citations from accumulated text
  const citations = extractCitations(fullText, shortIdMap);
  yield { type: 'citations', citations, retrieved_chunks: refused ? closest(found, opts) : chunks };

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
    has_sources: !refused && citations.length > 0,
    ...about,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}
