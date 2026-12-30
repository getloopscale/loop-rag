/**
 * Which reranker the service uses: the one injected by a test, the local cross-encoder with
 * `LOOPRAG_RERANKER=local`, or none. The local one downloads a model on its first use, so it has to be
 * asked for. With none, a request with `rerank: true` is refused: it used to get the same order back,
 * as if the passages had been compared (#365).
 */
import { createLocalReranker } from 'looprag-core/rerankers';
import type { Reranker } from 'looprag-core/rerankers';

export interface SelectRerankerOptions {
  /** Explicit Reranker injection (test seam). Wins over env-based pick. */
  readonly explicit?: Reranker;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

export function selectReranker(opts: SelectRerankerOptions = {}): Reranker | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  return env['LOOPRAG_RERANKER'] === 'local' ? createLocalReranker({}) : undefined;
}

/** The body of the 422 for a request that asks for a reranker the service does not have. */
export const RERANKER_NOT_CONFIGURED = {
  error: 'reranker_not_configured',
  detail: 'This server has no reranker. Send the request without rerank, or start the server with LOOPRAG_RERANKER=local.',
} as const;
