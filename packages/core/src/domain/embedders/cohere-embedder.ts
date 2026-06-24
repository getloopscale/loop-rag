/**
 * Cohere Embedder — embeddings via `cohere-ai` v8 `CohereClientV2`.
 *
 * Mirrors `openai-embedder.ts` (factory + injected-client test seam +
 * EmbedderError wrapping + executeWithBackoff reuse + provider/model identity).
 *
 * EC-4 (M7 blueprint) — Cohere embeddings are ASYMMETRIC: a query is embedded
 * with `inputType: 'search_query'` and documents with `inputType:
 * 'search_document'`. Getting this backwards silently degrades retrieval, so
 * `embed` (query) and `embedBatch` (documents) call the private
 * `embedWithInputType` helper with the correct type — `embed` does NOT delegate
 * to `embedBatch` (which would use the document type for a query).
 */

import { executeWithBackoff } from './_internal/execute-with-backoff.js';
import { EmbedderError } from './types.js';
import type { Embedder, EmbedOptions } from './types.js';

/** Minimum shape of the injected Cohere v2 client — narrows the SDK surface to
 * the single `embed` method we consume. Tests implement this directly. */
export interface CohereEmbedClient {
  embed: (
    params: Record<string, unknown>,
    requestOptions?: { abortSignal?: AbortSignal },
  ) => Promise<{ embeddings?: { float?: number[][] } }>;
}

export interface CohereEmbedderOptions {
  /** Cohere API key. Required unless a `client` is injected. */
  apiKey?: string;
  /** Embedding model. Default `embed-v4.0` (supports configurable
   * `outputDimension`, so it can match the schema's `vector(1536)` column). */
  model?: string;
  /** Output vector dimension. Default 1536 to match the `embeddings`
   * schema column (`vector(1536)`). Only honored by `embed-v4`+ models.
   * Review F-arch HIGH: the prior default `embed-english-v3.0` is fixed at
   * 1024-dim, which pgvector would reject at INSERT against `vector(1536)`. */
  dimensions?: number;
  /** Pre-constructed Cohere v2 client — DI for tests / custom config. */
  client?: CohereEmbedClient;
  /** Retry tuning (mirrors the OpenAI embedder). */
  maxRetries?: number;
  initialBackoff?: number;
  maxBackoff?: number;
}

const MODEL_DEFAULT = 'embed-v4.0';
/** Match the `embeddings` schema column `vector(1536)` (see schema.ts). */
const DIM_DEFAULT = 1536;
/** Cohere caps texts per embed call at 96 (V2EmbedRequest doc). */
const MAX_TEXTS_PER_CALL = 96;

export function createCohereEmbedder(opts: CohereEmbedderOptions = {}): Embedder {
  if (opts.client === undefined && (!opts.apiKey || typeof opts.apiKey !== 'string')) {
    throw new EmbedderError('apiKey is required (or inject a client)', null, {
      provided: typeof opts.apiKey,
    });
  }

  const model = opts.model ?? MODEL_DEFAULT;
  const dimensions = opts.dimensions ?? DIM_DEFAULT;
  const retryOpts = {
    maxRetries: opts.maxRetries ?? 3,
    initialBackoff: opts.initialBackoff ?? 1000,
    maxBackoff: opts.maxBackoff ?? 64000,
  };

  let client = opts.client;
  const ensureClient = async (): Promise<CohereEmbedClient> => {
    if (client !== undefined) return client;
    // Lazy import — cohere-ai is an optionalDependency (like openai).
    const mod = await import('cohere-ai');
    client = new mod.CohereClientV2({ token: opts.apiKey! }) as unknown as CohereEmbedClient;
    return client;
  };

  /** Asymmetric core (EC-4): embed `texts` with the given Cohere inputType. */
  async function embedWithInputType(
    texts: string[],
    inputType: 'search_query' | 'search_document',
    callOpts?: EmbedOptions,
  ): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (texts.length > MAX_TEXTS_PER_CALL) {
      throw new EmbedderError('Cohere embed batch exceeds the 96-text limit', null, {
        requested: texts.length,
        limit: MAX_TEXTS_PER_CALL,
        model,
      });
    }
    const c = await ensureClient();
    try {
      return await executeWithBackoff(async () => {
        const params: Record<string, unknown> = {
          texts,
          model,
          inputType,
          embeddingTypes: ['float'],
          outputDimension: dimensions,
        };
        const response = await c.embed(
          params,
          callOpts?.signal ? { abortSignal: callOpts.signal } : undefined,
        );
        const float = response.embeddings?.float;
        if (float === undefined) {
          throw new EmbedderError('Cohere returned no float embeddings', null, {
            model,
            inputType,
          });
        }
        if (float.length !== texts.length) {
          throw new EmbedderError(
            'Cohere returned a different number of embeddings than inputs',
            null,
            { requested: texts.length, received: float.length, model },
          );
        }
        return float;
      }, retryOpts);
    } catch (e) {
      // Preserve AbortError (cancellation) + already-typed EmbedderError; wrap
      // any other client failure for fail-loud, typed domain errors (Rule 8).
      if (e instanceof Error && e.name === 'AbortError') throw e;
      if (e instanceof EmbedderError) throw e;
      throw new EmbedderError('Cohere embed failed', e, { model, inputType });
    }
  }

  return {
    provider: 'cohere' as const,
    model,
    async embed(text: string, callOpts?: EmbedOptions): Promise<number[]> {
      const [vec] = await embedWithInputType([text], 'search_query', callOpts);
      return vec!;
    },
    async embedBatch(texts: string[], callOpts?: EmbedOptions): Promise<number[][]> {
      return embedWithInputType(texts, 'search_document', callOpts);
    },
  };
}
