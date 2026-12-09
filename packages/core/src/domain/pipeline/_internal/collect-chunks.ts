/**
 * Internal helper extracted from R1.5 `ingest.ts:28-36` so that
 * `chunkStage` (T1.2) and the orchestrator (T2.1) share a single
 * AsyncIterable→array materialization point.
 *
 * NOT exported from `looprag-core/pipeline` — internal-only.
 */

import type { ChunkedFragment } from '../../chunkers/types.js';

export async function collectChunks(
  iterable: AsyncIterable<ChunkedFragment>,
): Promise<ChunkedFragment[]> {
  const out: ChunkedFragment[] = [];
  for await (const fragment of iterable) {
    out.push(fragment);
  }
  return out;
}
