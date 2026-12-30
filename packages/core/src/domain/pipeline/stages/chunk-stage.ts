/**
 * `chunkStage` — second stage of the per-stage closures.
 * Delegates to `deps.chunker.chunk(parsed.loaded)` and materializes the
 * AsyncIterable into a sized array (downstream `embedStage` needs a
 * finite indexable input for `embedder.embedBatch(texts[])`).
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1 ADR D1 + D7.
 *
 * Empty-input invariant: an empty chunker yields zero fragments → empty
 * fragments[] returned without throw. Higher-level "zero chunks is an
 * error" semantics live in the orchestrator (T2.1), not in this stage.
 *
 * @see ChunkedDoc envelope at `./types.ts`
 */

import type { Chunker } from '../../chunkers/types.js';
import { collectChunks } from '../_internal/collect-chunks.js';
import { withOutline } from '../_internal/outline.js';
import { placePassages, type StoredText } from '../_internal/passage-places.js';

import type { ChunkedDoc, ParsedDoc } from './types.js';

export interface ChunkStageDeps {
  readonly chunker: Chunker<unknown>;
}

export async function chunkStage(
  deps: ChunkStageDeps,
  parsed: ParsedDoc,
  /** The name of the document, for the passages of one that has no title of its own. */
  documentName?: string,
  /** The text the document stores. With it, each passage knows where it is. */
  stored?: StoredText,
): Promise<ChunkedDoc> {
  const chunked = deps.chunker.chunk(parsed.loaded);
  const fragments = withOutline(await collectChunks(chunked), documentName);
  return { fragments: stored === undefined ? fragments : placePassages(fragments, stored), sourceUri: parsed.sourceUri };
}
