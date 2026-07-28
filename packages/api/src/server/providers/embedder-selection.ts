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
 *   2. Else (M7): `THEORAG_EMBEDDER_PROVIDER=cohere` + `COHERE_API_KEY` set → Cohere
 *      (default `embed-v4.0` @ `outputDimension: 1536` — matches the schema
 *      `vector(1536)` column so ingest persists; review F-arch HIGH fix).
 *   3. Else: OpenAI when `OPENAI_API_KEY` is set (length > 0).
 *   4. Else: stub with 1536 dimensions (matches OpenAI
 *      text-embedding-3-small width AND the schema `vector(1536)` cap).
 *
 * M7 OPERATIONAL CONSTRAINT (consistency guard deferred — see backlog
 * `m7-embedder-identity-consistency-guard`): the LOCKED rule keeps ingest +
 * query on the SAME env-selected embedder, so vectors stay comparable WITHIN
 * a deployment. But changing `THEORAG_EMBEDDER_PROVIDER` (or the model) AFTER
 * a collection is populated makes new query vectors incomparable to the stored
 * document vectors → silent garbage retrieval. Until the fail-fast guard is
 * wired at the retrieval boundary, do NOT switch the embedder on a populated
 * collection.
 *
 * Per plan ADR D6 the helper is ≤ 30 LoC pure selection — no logging,
 * no side-effects. Callers add observability at their own layer.
 */
import { createCohereEmbedder, createOpenAIEmbedder, createStubEmbedder } from '@usetheo/rag/embedders';
import type { Embedder } from '@usetheo/rag/embedders';
import type { BreakerRegistry } from '@usetheo/rag/resilience';

export interface SelectEmbedderOptions {
  /** Explicit embedder injection (test seam). Wins over env-based pick. */
  readonly explicit?: Embedder;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * v9-M3 T3.1 — circuit-breaker registry for the selected embedder. Absent → the
   * embedder is unguarded, which is what keeps this helper usable from tests and from
   * any caller that has no composition root to hand one down. The stub embedder makes
   * no external call and is never guarded.
   */
  readonly breakers?: BreakerRegistry;
}

export function selectEmbedder(opts: SelectEmbedderOptions = {}): Embedder {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;

  // M7: explicit Cohere selection (env-keyed) before the OpenAI default.
  const provider = (env['THEORAG_EMBEDDER_PROVIDER'] ?? '').toLowerCase();
  const cohereKey = env['COHERE_API_KEY'] ?? '';
  const breakers = opts.breakers !== undefined ? { breakers: opts.breakers } : {};
  if (provider === 'cohere' && cohereKey.length > 0) {
    return createCohereEmbedder({ apiKey: cohereKey, ...breakers });
  }

  const hasOpenAI = (env['OPENAI_API_KEY'] ?? '').length > 0;
  return hasOpenAI
    ? createOpenAIEmbedder({ ...breakers })
    : createStubEmbedder({ dimensions: DEFAULT_EMBEDDING_DIM });
}
