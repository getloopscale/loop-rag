/**
 * OpenAI embeddings provider — direct `openai@^6.x` client; no langchain
 * wrapper, no Vercel `ai` SDK gateway. Algorithm adapted from r2r
 * `py/core/providers/embeddings/openai.py` (Blueprint Q4 + Q5 + Q6
 * evidence). Per Unbreakable Rule 9 attribution: we did not reinvent the
 * retry/Matryoshka-validation/batch shape; we ported r2r's design.
 *
 * Per plan r1-3-embedders v1.1:
 *  - ADR D1: factory function returning `Embedder` interface (no class).
 *  - ADR D3: Matryoshka discrete dimensions per `MODEL_TO_DIMENSIONS`.
 *  - ADR D4: eager validation at construct + retry-with-jitter via
 *           the vendor SDK's own retry (ADR D5 — no in-call retry layer).
 *  - ADR D5: openai bumped to `^6.41.0`; v6 supports edge runtimes natively.
 *  - ADR D6: terminology surface — `tiktoken` is WASM (not native binding);
 *           `openai` is `^6.41.0` (not `^4.77.0`); `@xenova/transformers`
 *           legacy and `@huggingface/transformers` adoption are DEFERRED to
 *           the R1.3.x follow-up plan that ships `createLocalEmbedder` (the
 *           CLAUDE.md item-3 terminology fix lands then, not in R1.3 MVP).
 *
 * Edge-case absorptions in this file:
 *  - EC-1: runtime model whitelist check (TS narrows compile-time only).
 *  - EC-4: AbortError cancellation is propagated by the vendor SDK unwrapped.
 *  - EC-5: `client.embeddings.create({input, model, dimensions})` resolves
 *         to `{ data: Array<{ embedding: number[] }> }` — same shape as 4.x.
 *  - EC-6: re-encode-safe slice with bounded shrink loop to absorb tiktoken
 *         BPE boundary drift after decode→re-encode.
 */

import { loadOptionalModule } from '../_internal/load-optional-module.js';
import { createTiktokenTokenizer } from '../chunkers/tiktoken-tokenizer.js';
import type { Tokenizer } from '../chunkers/types.js';
import { PASS_THROUGH_BREAKER, UNKNOWN_WORKSPACE } from '../resilience/index.js';
import type { BreakerRegistry } from '../resilience/index.js';

import {
  MAX_INPUTS_PER_REQUEST,
  MAX_TOKENS_PER_REQUEST,
  MODEL_TO_DIMENSIONS,
  MODEL_TO_MAX_INPUT_TOKENS,
  MODEL_TO_TOKENIZER,
  type OpenAIEmbeddingModel,
} from './openai-tables.js';
import { EmbedderError, type Embedder, type EmbedOptions } from './types.js';

/** Construct-time options for `createOpenAIEmbedder`. */
export interface OpenAIEmbedderOptions {
  /** OpenAI embedding model. Default `text-embedding-3-small`. */
  model?: OpenAIEmbeddingModel;
  /** Vector dimension. Must appear in `MODEL_TO_DIMENSIONS[model]`. Defaults
   * to the largest (last) value for the selected model per ADR D3. */
  dimensions?: number;
  /** Token encoder; defaults to `createTiktokenTokenizer({ encoding: MODEL_TO_TOKENIZER[model] })`
   * (R1.4 F-wire-1 absorbed — consumes the lookup table instead of hardcoded literal).
   *
   * R1.4.x T0.1 ownership contract: when injected, the CALLER owns the
   * tokenizer lifecycle. `embedder.dispose()` will NOT dispose an injected
   * tokenizer. This is required by the R1.5 multi-consumer pattern where
   * a single tiktoken instance is shared across N embedders. */
  tokenizer?: Tokenizer;
  /**
   * v9-M3 T3.1 (ADR D2/D3) — OPTIONAL circuit-breaker registry. Absent → pass-through.
   *
   * The three former retry-tuning options (`maxRetries`, `initialBackoff`,
   * `maxBackoff`) were REMOVED: they configured an in-call retry layer that no longer
   * exists (ADR D5). The vendor's own retry is what survives, and it is tunable through
   * `clientOptions.maxRetries` / `clientOptions.timeout`, which forward to the SDK.
   */
  breakers?: BreakerRegistry;
  /** Pre-constructed OpenAI-compatible client — injection point for tests + custom
   * configuration. When omitted, a default client reads `OPENAI_API_KEY`
   * from the environment. Structurally typed (see `OpenAIEmbedClient`), so a real
   * `OpenAI` instance is accepted without this package naming the `openai` module. */
  client?: OpenAIEmbedClient;
  /** Forwarded to the default `OpenAI` constructor when `client` is omitted.
   * Useful for non-secret config (baseURL, organization, project). */
  clientOptions?: OpenAIClientOptions;
  /** Injection seam for the dynamic `openai` import. Internal — exists so the
   * absent-peer path is testable without uninstalling the package. */
  moduleImporter?: (specifier: string) => Promise<unknown>;
}

/**
 * The single method this provider consumes from the OpenAI SDK.
 *
 * Hand-written rather than `import type { OpenAI } from 'openai'` because
 * `looprag` SHIPS SOURCE: a consumer typechecks these `.ts` files directly, so a
 * surviving `import type … from 'openai'` breaks every consumer who did not install the
 * optional peer — exactly the E5 failure mode, one package over (plan v9-M0 ADR D4).
 * Structural typing means a real `OpenAI` instance still satisfies it.
 */
export interface OpenAIEmbedClient {
  embeddings: {
    create: (
      body: { model: string; input: string[]; dimensions?: number },
      options?: { signal?: AbortSignal },
    ) => Promise<{ data: { embedding: number[] }[] }>;
  };
}

/** The constructor options this provider actually forwards. Deliberately not the SDK's
 * full `ClientOptions` — see the note on `OpenAIEmbedClient`. */
export interface OpenAIClientOptions {
  apiKey?: string;
  baseURL?: string;
  maxRetries?: number;
  timeout?: number;
}

interface SizedText {
  readonly text: string;
  readonly tokens: number;
}

/** The texts in their order, in groups that one request may carry. */
function requestsFor(texts: readonly SizedText[]): string[][] {
  const requests: string[][] = [];
  let tokens = 0;
  for (const one of texts) {
    const current = requests.at(-1);
    if (current === undefined || current.length === MAX_INPUTS_PER_REQUEST || tokens + one.tokens > MAX_TOKENS_PER_REQUEST) {
      requests.push([one.text]);
      tokens = one.tokens;
    } else {
      current.push(one.text);
      tokens += one.tokens;
    }
  }
  return requests;
}

/** EC-6 absorbed: bounded re-encode-safe truncation. tiktoken BPE means a
 * decoded prefix may re-encode to a slightly different token count (drift
 * usually ±1-2 tokens). Loop shrinks the slice until re-encoding fits the
 * model's max input token limit. */
function truncateToLimit(
  text: string,
  model: OpenAIEmbeddingModel,
  tokenizer: Tokenizer,
): SizedText {
  // R1.4.x T0.2 (EC-7): wrap raw tokenizer encode/decode errors in
  // EmbedderError with `cause` preserved. Path A chosen per Unbreakable
  // Rule 8: contract consistency — every failure mode out of this function
  // is EmbedderError. Callers can rely on a single typed error and walk
  // `err.cause` to inspect the original tokenizer failure when needed.
  const maxInputTokens = MODEL_TO_MAX_INPUT_TOKENS[model];
  let tokens: number[];
  try {
    tokens = tokenizer.encode(text);
  } catch (err) {
    if (err instanceof EmbedderError) throw err;
    throw new EmbedderError(
      'tokenizer.encode failed during truncation',
      err,
      { model, stage: 'initial_encode' },
    );
  }
  if (tokens.length <= maxInputTokens) return { text, tokens: tokens.length };

  let sliceLen = maxInputTokens;
  // Cap the shrink loop so we never spin indefinitely if a tokenizer
  // produces wild drift; 8 is empirically generous — BPE re-encode drift
  // after 8191 tokens is ≤ 2 tokens (R1.3 review F-arch-4 → R1.4 T0.1
  // tightened from 32 to 8).
  const TRUNCATE_SHRINK_CAP = 8;
  for (let attempt = 0; attempt < TRUNCATE_SHRINK_CAP; attempt++) {
    let candidate: string;
    let reencoded: number[];
    try {
      candidate = tokenizer.decode(tokens.slice(0, sliceLen));
      reencoded = tokenizer.encode(candidate);
    } catch (err) {
      if (err instanceof EmbedderError) throw err;
      throw new EmbedderError(
        'tokenizer encode/decode failed during truncation shrink loop',
        err,
        { model, stage: 'shrink_loop', attempt, sliceLen },
      );
    }
    if (reencoded.length <= maxInputTokens) return { text: candidate, tokens: reencoded.length };
    sliceLen -= Math.max(1, reencoded.length - maxInputTokens);
    if (sliceLen <= 0) {
      throw new EmbedderError(
        'truncation could not fit input below max_input_tokens',
        null,
        { model, max_input_tokens: maxInputTokens, original_tokens: tokens.length },
      );
    }
  }
  throw new EmbedderError(
    `truncation re-encode loop exceeded ${TRUNCATE_SHRINK_CAP} attempts`,
    null,
    { model, max_input_tokens: maxInputTokens, cap: TRUNCATE_SHRINK_CAP },
  );
}

/** Build a deterministic-ish `Embedder` backed by the OpenAI embeddings API.
 *
 * Eager validation at construct time (Unbreakable Rule 8):
 *  - `OPENAI_API_KEY` must be present in the environment OR `opts.client`
 *    must be supplied.
 *  - `opts.model` must be a known OpenAI embedding model (EC-1).
 *  - `opts.dimensions` must be a discrete value from `MODEL_TO_DIMENSIONS[model]`.
 *
 * Throws `EmbedderError` (with `cause` + `context`) on any validation
 * failure — never a generic `Error` or `TypeError`. */
/** Validate opts and resolve model + dimensions (CC extraction from createOpenAIEmbedder). */
function resolveEmbedderConfig(opts: OpenAIEmbedderOptions): {
  model: OpenAIEmbeddingModel;
  dimensions: number;
  allowedDims: readonly number[];
} {
  if (opts.client === undefined && !process.env['OPENAI_API_KEY']) {
    throw new EmbedderError('OPENAI_API_KEY environment variable required', null, {
      method: 'createOpenAIEmbedder',
    });
  }
  const model = opts.model ?? 'text-embedding-3-small';
  if (!(model in MODEL_TO_DIMENSIONS)) {
    throw new EmbedderError(`model not supported: ${String(model)}`, null, {
      model,
      allowed: Object.keys(MODEL_TO_DIMENSIONS),
    });
  }
  const allowedDims: readonly number[] = MODEL_TO_DIMENSIONS[model];
  const dimensions = opts.dimensions ?? allowedDims[allowedDims.length - 1]!;
  if (!allowedDims.includes(dimensions)) {
    throw new EmbedderError(`dimensions ${dimensions} not supported for ${model}`, null, {
      model,
      dimensions,
      allowed: [...allowedDims],
    });
  }
  return { model, dimensions, allowedDims };
}

export function createOpenAIEmbedder(opts: OpenAIEmbedderOptions = {}): Embedder {
  const { model, dimensions } = resolveEmbedderConfig(opts);

  // Lazy client (ADR D4) — mirrors `cohere-embedder.ts` ensureClient and five sibling
  // providers. The factory stays SYNCHRONOUS and imports nothing: `openai` is an
  // optional peer, so merely importing this module (or the embedders barrel) must never
  // require it. Only an actual embed call does.
  let client = opts.client;
  const ensureClient = async (): Promise<OpenAIEmbedClient> => {
    if (client !== undefined) return client;
    const mod = await loadOptionalModule<{ default: new (o?: OpenAIClientOptions) => OpenAIEmbedClient }>(
      'openai',
      'OpenAI embedder',
      opts.moduleImporter,
    );
    // Concurrent first calls can both land here; Node's module cache makes the second
    // import a cache hit and the second assignment stores an equivalent instance. The
    // guaranteed invariant is "every caller receives a usable client", not
    // "exactly one client is constructed" — the same trade the six siblings make.
    client = new mod.default(opts.clientOptions);
    return client;
  };
  const ownsTokenizer = opts.tokenizer === undefined;
  const tokenizer =
    opts.tokenizer ?? createTiktokenTokenizer({ encoding: MODEL_TO_TOKENIZER[model] });

  // v9-M3 T3.1 — one circuit per embeddings provider. `EmbedOptions` carries no
  // tenant, so every caller shares it; that limit is declared, not hidden behind an
  // option nothing populates.
  const guarded = opts.breakers?.for('openai-embeddings', UNKNOWN_WORKSPACE) ?? PASS_THROUGH_BREAKER;

  return {
    // R1.5.x F-arch-1 fix (ADR D1): expose provider + model identity at
    // the interface boundary so the R1.5 pipeline can persist real labels
    // into embeddings.provider + embeddings.model. Model is the value
    // resolved at construction time (after EC-1 whitelist check above).
    provider: 'openai' as const,
    model,
    async embed(text: string, callOpts?: EmbedOptions): Promise<number[]> {
      const [vec] = await this.embedBatch([text], callOpts);
      return vec!;
    },

    async embedBatch(texts: string[], callOpts?: EmbedOptions): Promise<number[][]> {
      if (texts.length === 0) return [];

      // Precise tiktoken truncation per text — fail-loud on tokenizer error.
      const requests = requestsFor(texts.map((t) => truncateToLimit(t, model, tokenizer)));

      // ADR D5 applied after the per-SDK audit: the in-call retry layer is gone.
      // `openai@6.42.0` retries 2× by default, honours `retry-after` /
      // `retry-after-ms`, filters on 408/409/429/5xx and obeys the `x-should-retry`
      // server override (`client.js:516-536`); its uncapped `Retry-After` (`:559`) is
      // bounded by T0.2's absolute deadline. Audited, not assumed: idempotency-key
      // generation is gated on `idempotencyHeader && method !== 'get'` (`:607`), NOT on
      // `maxRetries > 0` — the stripe-node hazard does not apply here.
      const send = (input: string[]): Promise<number[][]> => guarded.execute(async (signal) => {
        const openai = await ensureClient();
        const response = await openai.embeddings.create(
          {
            model,
            input,
            dimensions,
          },
          { signal },
        );
        // R1.4 T0.4 / F-dom-3: defensive guard — OpenAI may return 200 with
        // fewer (or zero) embeddings on content-filter rejection. Without this
        // guard, the non-null assertion in `embed` would let `undefined`
        // propagate silently to the persist layer.
        if (response.data.length !== input.length) {
          throw new EmbedderError(
            'OpenAI returned a different number of embeddings than inputs (possible content-filter rejection)',
            null,
            {
              requested: input.length,
              received: response.data.length,
              model,
            },
          );
        }
        return response.data.map((d) => d.embedding);
      }, callOpts?.signal);

      // One after the other: a large document must not take the rate limit of the others.
      const vectors: number[][] = [];
      for (const input of requests) vectors.push(...(await send(input)));
      return vectors;
    },

    dispose() {
      // R1.4.x T0.1 (EC-1): only dispose the tokenizer when WE own it. An
      // injected tokenizer belongs to the caller; auto-disposing it would
      // corrupt other consumers sharing the same instance (R1.5 scenario).
      if (ownsTokenizer) tokenizer.dispose?.();
    },
  };
}
