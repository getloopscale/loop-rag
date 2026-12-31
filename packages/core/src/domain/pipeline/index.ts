/**
 * Public barrel for `looprag-core/pipeline`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.5 + ADR D1. Ships R1.5
 * end-to-end RAG orchestrator factory + interface + supporting types
 * + error class.
 */

import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import { ingestImpl } from './ingest.js';
import { queryImpl } from './query.js';
import { PipelineError } from './types.js';
import type {
  AnswerOptions,
  IngestInput,
  Pipeline,
  PipelineDeps,
  QueryOptions,
} from './types.js';

const REQUIRED_DEPS = ['pool', 'loader', 'chunker', 'embedder', 'retriever', 'llmProvider'] as const;

export function createAnswerPipeline(deps: PipelineDeps): Pipeline {
  // Eager validation (Unbreakable Rule 8): fail-fast at construction
  for (const key of REQUIRED_DEPS) {
    if (!deps[key]) {
      throw new PipelineError(
        `createAnswerPipeline: deps.${key} is required`,
        null,
        { provided_keys: Object.keys(deps) },
      );
    }
  }
  // R1.5.x EC-4 absorbed: defensive runtime guards against consumers
  // mutating the Embedder via `as any` to omit identity fields. TS narrowing
  // catches the common case at compile time; this is the belt for `as any`
  // bypass and JSON-deserialized config.
  if (typeof deps.embedder.provider !== 'string' || !deps.embedder.provider) {
    throw new PipelineError(
      'createAnswerPipeline: deps.embedder.provider must be a non-empty string',
      null,
      { embedder_provider: deps.embedder.provider },
    );
  }
  if (typeof deps.embedder.model !== 'string' || !deps.embedder.model) {
    throw new PipelineError(
      'createAnswerPipeline: deps.embedder.model must be a non-empty string',
      null,
      { embedder_model: deps.embedder.model },
    );
  }
  return {
    ingest: (input: IngestInput) => ingestImpl(deps, input),
    query: (question: string, opts?: QueryOptions) => queryImpl(deps, question, opts),
    answer: (question: string, opts?: AnswerOptions) => answerImpl(deps, question, opts),
    answerStream: (question: string, opts?: AnswerOptions) => answerStreamImpl(deps, question, opts),
  };
}

// Re-exports
export type {
  AnswerDelta,
  Pipeline,
  PipelineDeps,
  IngestInput,
  IngestResult,
  QueryOptions,
  AnswerOptions,
} from './types.js';
export { EVIDENCE_TRIALS, PipelineError } from './types.js';
export type { EvidenceTrial } from './types.js';
export { ANSWER_PROMPT_ID } from './_internal/prompt.js';
export { embeddedText, sectionInCopy } from './_internal/outline.js';

// r4-api-worker-pipeline-wiring v1.1 — public exports for the 4
// per-stage closures (T1.1-T1.4). Consumed by:
//   - this file's own `createAnswerPipeline().ingest` (R1.5 backward-compat
//     surface; routes through ingestImpl which itself composes the 4)
//   - `packages/api/src/worker-stage-executor.ts` composition root
export { parseStage } from './stages/parse-stage.js';
export type { ParseStageDeps, ParseStageInput } from './stages/parse-stage.js';
export { chunkStage } from './stages/chunk-stage.js';
export type { ChunkStageDeps } from './stages/chunk-stage.js';
export { embedStage } from './stages/embed-stage.js';
export type { EmbedStageDeps, EmbedStageOptions } from './stages/embed-stage.js';
export { storeStage } from './stages/store-stage.js';
export type { StoreStageDeps, StoreStageTarget } from './stages/store-stage.js';
export { parseOkfFrontmatter } from '../wiki/okf-frontmatter.js';
export type { OkfFrontmatter, ParsedOkf } from '../wiki/okf-frontmatter.js';
export { buildOkfWikiPages, sanitizeConceptName } from '../wiki/okf-producer.js';
export type { WikiPageDraft, ProducerOptions } from '../wiki/okf-producer.js';
export { createWikiLinkResolver, resolveWikiLinks } from '../wiki/wiki-links.js';
export type { LinkedPage, ResolvedWikiLinks } from '../wiki/wiki-links.js';
export { findWikilinks, parseWikilinks, slugifyWikiName, splitHeading } from '../wiki/wikilink-parser.js';
export { createWikiRelinker, sentenceAround } from '../wiki/wiki-rename.js';
export type { WikiRelinker, WikiRename } from '../wiki/wiki-rename.js';
export type { WikiLink } from '../wiki/wikilink-parser.js';
export { isFolderMarker } from '../wiki/folder-marker.js';
export { normalizeOkfPath } from '../wiki/okf-path.js';
export { buildOkfIndex } from '../wiki/okf-index.js';
export type { OkfIndexPage } from '../wiki/okf-index.js';
export { buildLogEntry, prependLogEntry } from '../wiki/okf-log.js';
export { buildBundleEntries, bundleEntryPath } from '../wiki/okf-bundle.js';
export type { OkfBundlePage, BundleEntry } from '../wiki/okf-bundle.js';
// The heuristic extractor is re-exported for the OKF wiki materialisation path
// (handlers/documents.ts), NOT for GraphRAG ingest — that substrate is removed (ADR 0009).
export { createHeuristicExtractor, type GraphExtractor } from '../extraction/index.js';
export type {
  ParsedDoc,
  ChunkedDoc,
  EmbeddedDoc,
  StoreResult,
  TokenBucket,
} from './stages/types.js';
