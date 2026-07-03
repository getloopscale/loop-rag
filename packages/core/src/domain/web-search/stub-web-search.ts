/** Deterministic stub web search (M3) — for CI/dev + unit tests. Mirrors
 * `createStubQueryRewriter`. Returns the configured chunks (default: none). */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import type { WebSearch } from './types.js';

export interface StubWebSearchOptions {
  /** Chunks the stub returns for any query. Default: `[]` (a corpus-miss that
   * the web could not help either). */
  readonly chunks?: ScoredChunk[];
}

export function createStubWebSearch(opts: StubWebSearchOptions = {}): WebSearch {
  return {
    search(): Promise<ScoredChunk[]> {
      return Promise.resolve(opts.chunks ?? []);
    },
  };
}
