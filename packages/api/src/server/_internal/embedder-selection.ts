import { DEFAULT_EMBEDDING_DIM } from '@usetheo/rag/contract/_shared';
/**
 * R4.1.4 /review F-xval-2 + F-dom-dp-4 absorption — shared embedder
 * selection helper used by both `createApp` (HTTP retrieval path) AND
 * `buildDefaultStageExecutor` (worker ingest path). Eliminates the
 * byte-identical duplicate flagged across architecture + cross-validation
 * + data-pipeline domain reviews.
 *
 * Selection rule (LOCKED — both sites MUST agree to keep schema R0.2
 * unique idx `(chunk_id, provider, model)` honored: same embedder for
 * ingest + query → cosine compares like-vectors only):
 *
 *   1. Explicit injection via `opts.explicit` wins.
 *   2. Else: OpenAI when `OPENAI_API_KEY` is set (length > 0).
 *   3. Else: stub with 1536 dimensions (matches OpenAI
 *      text-embedding-3-small width AND the schema `vector(1536)` cap).
 *
 * Per plan ADR D6 the helper is ≤ 30 LoC pure selection — no logging,
 * no side-effects. Callers add observability at their own layer.
 */
import { createOpenAIEmbedder, createStubEmbedder } from '@usetheo/rag/embedders';
import type { Embedder } from '@usetheo/rag/embedders';

export interface SelectEmbedderOptions {
  /** Explicit embedder injection (test seam). Wins over env-based pick. */
  readonly explicit?: Embedder;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

export function selectEmbedder(opts: SelectEmbedderOptions = {}): Embedder {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  const hasOpenAI = (env['OPENAI_API_KEY'] ?? '').length > 0;
  return hasOpenAI ? createOpenAIEmbedder({}) : createStubEmbedder({ dimensions: DEFAULT_EMBEDDING_DIM });
}
