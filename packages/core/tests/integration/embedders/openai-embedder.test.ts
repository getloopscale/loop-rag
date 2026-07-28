import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import OpenAI from 'openai';

// R1.4.x.1 T1.1 (F-2): Mock createTiktokenTokenizer at module-level so the
// T0.1 default_tokenizer_dispose_chains test can spy on the embedder's
// internal `tokenizer.dispose()` cascade. Other tests in this file either
// inject their own Tokenizer (passed via opts.tokenizer) OR don't call
// embed (so the mock encode=[] short-circuit is irrelevant). Mock is
// hoisted; safe in this file because no test relies on the REAL tiktoken
// for its assertion (only the live-gated T3.2 OpenAI test uses real tokens,
// and it SKIPs without OPENAI_API_KEY).
vi.mock('../../../src/domain/chunkers/tiktoken-tokenizer.js', () => ({
  createTiktokenTokenizer: vi.fn(() => ({
    encode: () => [],
    decode: () => '',
    dispose: vi.fn(),
  })),
}));

import { createOpenAIEmbedder } from '../../../src/domain/embedders/openai-embedder.js';
import { EmbedderError } from '../../../src/domain/embedders/types.js';
import {
  MODEL_TO_DIMENSIONS,
  MODEL_TO_MAX_INPUT_TOKENS,
} from '../../../src/domain/embedders/openai-tables.js';
import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';
import type { Tokenizer } from '../../../src/domain/chunkers/types.js';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

/** Stub setTimeout so retry backoffs do not block the test loop. */
function stubSyncTimers(): void {
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    cb: () => void,
  ) => {
    cb();
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout);
}

/** Build a fake `OpenAI` client with a controllable `embeddings.create`. */
function fakeClient(impl: (params: {
  model: string;
  input: string[];
  dimensions: number;
}) => Promise<{ data: { embedding: number[] }[] }>): OpenAI {
  const create = vi.fn(impl);
  const client = {
    embeddings: { create },
  } as unknown as OpenAI;
  // Stash the spy on the object for test introspection.
  (client as unknown as { __createSpy: typeof create }).__createSpy = create;
  return client;
}

function spyOf(client: OpenAI): ReturnType<typeof vi.fn> {
  return (client as unknown as { __createSpy: ReturnType<typeof vi.fn> }).__createSpy;
}

describe('createOpenAIEmbedder eager validation (T3.1)', () => {
  const SAVED_KEY = process.env['OPENAI_API_KEY'];
  beforeEach(() => {
    delete process.env['OPENAI_API_KEY'];
  });
  afterEach(() => {
    if (SAVED_KEY === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = SAVED_KEY;
    vi.restoreAllMocks();
  });

  it('throws EmbedderError when OPENAI_API_KEY absent AND no client injected', () => {
    expect(() => createOpenAIEmbedder()).toThrow(EmbedderError);
  });

  it('does NOT throw when client is injected (skips env check)', () => {
    const client = fakeClient(async () => ({ data: [] }));
    expect(() => createOpenAIEmbedder({ client })).not.toThrow();
  });

  it('exposes provider="openai" + model=<resolved> per R1.5.x F-arch-1 contract', () => {
    const client = fakeClient(async () => ({ data: [] }));
    const eDefault = createOpenAIEmbedder({ client });
    expect(eDefault.provider).toBe('openai');
    expect(eDefault.model).toBe('text-embedding-3-small');

    const eLarge = createOpenAIEmbedder({ client, model: 'text-embedding-3-large' });
    expect(eLarge.provider).toBe('openai');
    expect(eLarge.model).toBe('text-embedding-3-large');
  });

  it('EC-1: throws EmbedderError on unknown model (not TypeError)', () => {
    const client = fakeClient(async () => ({ data: [] }));
    try {
      createOpenAIEmbedder({
        client,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        model: 'gpt-4' as any,
      });
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(EmbedderError);
      const e = err as EmbedderError;
      expect(e.context?.['model']).toBe('gpt-4');
      const allowed = e.context?.['allowed'] as string[] | undefined;
      expect(allowed).toContain('text-embedding-3-small');
      expect(allowed).toContain('text-embedding-3-large');
    }
  });

  it('throws on unsupported dimension for text-embedding-3-small (384)', () => {
    const client = fakeClient(async () => ({ data: [] }));
    expect(() =>
      createOpenAIEmbedder({
        client,
        model: 'text-embedding-3-small',
        dimensions: 384,
      }),
    ).toThrow(EmbedderError);
  });

  it('throws on unsupported dimension for text-embedding-3-large (2048)', () => {
    const client = fakeClient(async () => ({ data: [] }));
    expect(() =>
      createOpenAIEmbedder({
        client,
        model: 'text-embedding-3-large',
        dimensions: 2048,
      }),
    ).toThrow(EmbedderError);
  });

  it('accepts all 3-small dimensions [512, 1536]', () => {
    const client = fakeClient(async () => ({ data: [] }));
    for (const dim of MODEL_TO_DIMENSIONS['text-embedding-3-small']) {
      expect(() =>
        createOpenAIEmbedder({
          client,
          model: 'text-embedding-3-small',
          dimensions: dim,
        }),
      ).not.toThrow();
    }
  });

  it('accepts all 3-large dimensions [256, 1024, 3072]', () => {
    const client = fakeClient(async () => ({ data: [] }));
    for (const dim of MODEL_TO_DIMENSIONS['text-embedding-3-large']) {
      expect(() =>
        createOpenAIEmbedder({
          client,
          model: 'text-embedding-3-large',
          dimensions: dim,
        }),
      ).not.toThrow();
    }
  });

  it('default model is text-embedding-3-small (verified via embed call)', async () => {
    const client = fakeClient(async ({ model }) => ({
      data: [{ embedding: [model.length] }],
    }));
    const e = createOpenAIEmbedder({ client });
    await e.embed('x');
    expect(spyOf(client).mock.calls[0]?.[0]).toMatchObject({
      model: 'text-embedding-3-small',
    });
  });

  it('default dim = largest of model (1536 for 3-small)', async () => {
    const client = fakeClient(async ({ dimensions }) => ({
      data: [{ embedding: new Array(dimensions).fill(0) }],
    }));
    const e = createOpenAIEmbedder({ client });
    await e.embed('x');
    expect(spyOf(client).mock.calls[0]?.[0]).toMatchObject({
      dimensions: 1536,
    });
  });
});

describe('createOpenAIEmbedder embed + batch + truncation (T3.2)', () => {
  // R1.4 T0.2 / R1.3 F-tests-1: snapshot env before mutation; restore in
  // afterEach to prevent file-level leakage (mirror T3.1 describe pattern).
  const SAVED_KEY_T32 = process.env['OPENAI_API_KEY'];
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'sk-test-1234';
  });
  afterEach(() => {
    if (SAVED_KEY_T32 === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = SAVED_KEY_T32;
    vi.restoreAllMocks();
  });

  it('embedBatch calls client.embeddings.create with { model, input, dimensions }', async () => {
    const client = fakeClient(async ({ input }) => ({
      data: input.map((s) => ({ embedding: [s.length] })),
    }));
    const e = createOpenAIEmbedder({ client });
    const vectors = await e.embedBatch(['hello', 'world']);
    expect(vectors).toEqual([[5], [5]]);
    expect(spyOf(client)).toHaveBeenCalledTimes(1);
    expect(spyOf(client).mock.calls[0]?.[0]).toMatchObject({
      model: 'text-embedding-3-small',
      input: ['hello', 'world'],
      dimensions: 1536,
    });
  });

  it('embed delegates to embedBatch and returns the first vector', async () => {
    const client = fakeClient(async () => ({
      data: [{ embedding: [1, 2, 3] }],
    }));
    const e = createOpenAIEmbedder({ client });
    const v = await e.embed('one text');
    expect(v).toEqual([1, 2, 3]);
  });

  it('embedBatch on empty array returns empty without hitting the client', async () => {
    const client = fakeClient(async () => ({ data: [] }));
    const e = createOpenAIEmbedder({ client });
    const vs = await e.embedBatch([]);
    expect(vs).toEqual([]);
    expect(spyOf(client)).not.toHaveBeenCalled();
  });

  // v9-M3 T3.1 (ADR D5) — the two tests that used to live here asserted THIS adapter's
  // own retry loop ("retries on transient failure then succeeds", "throws after
  // maxRetries"). That loop is gone on purpose: stacked on the vendor SDK's own 3
  // attempts it produced up to nine upstream calls per logical call, and the vendor's
  // policy is strictly broader than ours was (it honours `Retry-After`, filters on
  // status, and obeys the `x-should-retry` server override). Deleting them outright
  // would have removed the guard entirely, so they are REPLACED by the inverse
  // assertion — the one that fails if anybody re-adds a layer here.
  it('makes exactly ONE upstream attempt of its own — no in-call retry layer', async () => {
    let calls = 0;
    const client = fakeClient(async () => {
      calls++;
      throw new Error('upstream down');
    });
    const e = createOpenAIEmbedder({ client });

    await expect(e.embed('x')).rejects.toThrow('upstream down');

    expect(calls).toBe(1);
  });

  it('a transient failure is NOT absorbed here — it surfaces for the vendor layer to own', async () => {
    // The complement: with the in-call loop gone, a first-attempt failure propagates
    // instead of being silently retried. In production the vendor SDK is the layer that
    // retries; with an injected client there is no vendor layer, and that is exactly
    // what makes the absence observable.
    let calls = 0;
    const client = fakeClient(async () => {
      calls++;
      if (calls < 2) throw new Error('transient 500');
      return { data: [{ embedding: [9] }] };
    });
    const e = createOpenAIEmbedder({ client });

    await expect(e.embed('x')).rejects.toThrow('transient 500');

    expect(calls).toBe(1);
  });

  it('EC-4: propagates AbortError without retry', async () => {
    stubSyncTimers();
    const abortErr = new Error('caller canceled');
    abortErr.name = 'AbortError';
    const client = fakeClient(async () => {
      throw abortErr;
    });
    const e = createOpenAIEmbedder({
      client,
      maxRetries: 5,
      initialBackoff: 10,
      maxBackoff: 100,
    });
    await expect(e.embed('x')).rejects.toBe(abortErr);
    expect(spyOf(client)).toHaveBeenCalledTimes(1);
  });

  it('truncates input via tokenizer when text exceeds max_input_tokens', async () => {
    const client = fakeClient(async ({ input }) => ({
      data: input.map((s) => ({ embedding: [s.length] })),
    }));

    // Fake tokenizer: encode = each codepoint, decode = first N chars. We
    // simulate text whose encoded length exceeds maxInputTokens=8191.
    const tokenizer: Tokenizer = {
      encode(text) {
        return Array.from(text).map((_, i) => i);
      },
      decode(tokens) {
        // Return a string whose `.encode` length is exactly tokens.length
        // (one char per token). Re-encode loop converges immediately.
        return 'x'.repeat(tokens.length);
      },
    };

    const e = createOpenAIEmbedder({ client, tokenizer });
    const max = MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-small'];
    const oversized = 'x'.repeat(max + 100);
    await e.embed(oversized);
    const passedInput = (spyOf(client).mock.calls[0]?.[0] as { input: string[] })
      .input[0]!;
    expect(passedInput.length).toBeLessThanOrEqual(max);
  });

  it('EC-6: truncation re-encode boundary — final input fits maxInputTokens', async () => {
    const client = fakeClient(async ({ input }) => ({
      data: input.map((s) => ({ embedding: [s.length] })),
    }));

    // Fake tokenizer with deliberate BPE drift: decode/encode adds +2 tokens
    // for the first 3 attempts, then converges. Forces shrink loop.
    let driftAttempt = 0;
    const tokenizer: Tokenizer = {
      encode(text) {
        if (driftAttempt < 3) {
          driftAttempt++;
          return new Array(text.length + 2).fill(0); // drift
        }
        return new Array(text.length).fill(0);
      },
      decode(tokens) {
        return 'x'.repeat(tokens.length);
      },
    };

    const e = createOpenAIEmbedder({ client, tokenizer });
    const max = MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-small'];
    // Start with text that initial-encodes > max (drift adds +2 to its length).
    const text = 'x'.repeat(max + 50);
    await e.embed(text);
    const passedInput = (spyOf(client).mock.calls[0]?.[0] as { input: string[] })
      .input[0]!;
    // After drift converges, the passed input has length such that re-encode
    // (which returns one token per char) is <= max.
    expect(passedInput.length).toBeLessThanOrEqual(max);
  });

  it('R1.4 T0.1: truncateToLimit caps at 8 attempts (was 32; BPE drift ≤ 2)', async () => {
    const client = fakeClient(async () => ({
      data: [{ embedding: [0] }],
    }));

    // Pathological tokenizer: encode CONSTANT 8200 regardless of input. The
    // re-encode shrink loop sees `encoded=8200 > max=8191` every iteration and
    // shrinks sliceLen by 9 each time. With cap=8, sliceLen never reaches 0,
    // so the post-loop "exceeded N attempts" throw fires.
    let encodeCalls = 0;
    const tokenizer: Tokenizer = {
      encode() {
        encodeCalls++;
        return new Array(8200).fill(0);
      },
      decode(tokens) {
        return 'x'.repeat(tokens.length);
      },
    };

    const e = createOpenAIEmbedder({ client, tokenizer });
    const max = MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-small'];
    const text = 'x'.repeat(max + 50);
    await expect(e.embed(text)).rejects.toBeInstanceOf(EmbedderError);
    // Initial encode(text) + 8 in-loop encode calls = 9 max (cap=8 exits via
    // post-loop throw). Was: 1 + 32 = 33 under the old cap.
    expect(encodeCalls).toBeLessThanOrEqual(9);
  });

  it('does NOT truncate when text fits under max_input_tokens', async () => {
    const client = fakeClient(async ({ input }) => ({
      data: input.map((s) => ({ embedding: [s.length] })),
    }));
    const tokenizer: Tokenizer = {
      encode(text) {
        return new Array(text.length).fill(0);
      },
      decode(tokens) {
        return 'x'.repeat(tokens.length);
      },
    };
    const e = createOpenAIEmbedder({ client, tokenizer });
    const small = 'x'.repeat(100);
    await e.embed(small);
    const passedInput = (spyOf(client).mock.calls[0]?.[0] as { input: string[] })
      .input[0]!;
    expect(passedInput).toBe(small);
  });

  it('fail-loud on tokenizer encode error (no swallow)', async () => {
    const client = fakeClient(async () => ({ data: [] }));
    const tokenizer: Tokenizer = {
      encode() {
        throw new EmbedderError('tokenizer corrupted', null);
      },
      decode() {
        return '';
      },
    };
    const e = createOpenAIEmbedder({ client, tokenizer });
    await expect(e.embed('x')).rejects.toBeInstanceOf(EmbedderError);
  });

  it('T0.2 wraps_raw_tokenizer_error_in_embedder_error', async () => {
    // R1.4.x T0.2 (EC-7): raw `Error` thrown by tokenizer must be wrapped in
    // EmbedderError with `cause` preserved. Path A chosen per Inquebrável
    // Rule 8 — caller gets typed domain error consistently across all
    // failure modes of the embedder.
    const client = fakeClient(async () => ({ data: [] }));
    const rawError = new Error('upstream tiktoken WASM panic');
    const tokenizer: Tokenizer = {
      encode() {
        throw rawError; // NOT an EmbedderError; raw Error
      },
      decode() {
        return '';
      },
    };
    const e = createOpenAIEmbedder({ client, tokenizer });
    try {
      await e.embed('x');
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(EmbedderError);
      const wrapped = err as EmbedderError;
      expect(wrapped.message).toMatch(/tokenizer.encode failed/);
      expect(wrapped.cause).toBe(rawError); // cause chain preserved
      expect(wrapped.context?.['stage']).toBe('initial_encode');
    }
    recordScenarioPass(
      SCENARIO_TITLES.T0_2_wraps_raw_tokenizer_error_in_embedder_error,
    );
  });

  it('R1.4 T0.4 / F-dom-3: throws on content-filter mismatch (response.data.length !== truncated.length)', async () => {
    const client = fakeClient(async () => ({
      // Simulate OpenAI content-filter rejection: 200 OK with empty data
      data: [],
    }));
    const e = createOpenAIEmbedder({ client });
    try {
      await e.embed('triggers content filter');
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(EmbedderError);
      const ctx = (err as EmbedderError).context;
      expect(ctx?.['requested']).toBe(1);
      expect(ctx?.['received']).toBe(0);
      expect(ctx?.['model']).toBe('text-embedding-3-small');
    }
  });

  it('T0.1 default_tokenizer_dispose_chains', () => {
    // R1.4.x.1 T1.1 (F-2 absorbed): SPY-BASED assertion replaces the
    // vacuous `not.toThrow()` test. With createTiktokenTokenizer mocked
    // at module-level (top of file), the embedder's default-construction
    // path returns the same mock tokenizer instance. After embedder.dispose(),
    // we assert that the underlying tokenizer.dispose() was called EXACTLY
    // ONCE. If `if (ownsTokenizer)` is deleted from openai-embedder.ts,
    // this test FAILS (negative invariant). Symmetric with the injected-
    // tokenizer test that uses vi.fn() spy + asserts not-called.
    const client = fakeClient(async () => ({ data: [] }));
    const mockedFactory = vi.mocked(createTiktokenTokenizer);
    mockedFactory.mockClear();
    const e = createOpenAIEmbedder({ client });
    // The factory was called exactly once during construction.
    expect(mockedFactory).toHaveBeenCalledTimes(1);
    const tokenizerInstance = mockedFactory.mock.results[0]!.value as {
      dispose: ReturnType<typeof vi.fn>;
    };
    expect(tokenizerInstance.dispose).not.toHaveBeenCalled();
    e.dispose?.();
    expect(tokenizerInstance.dispose).toHaveBeenCalledTimes(1);
    recordScenarioPass(SCENARIO_TITLES.T0_1_default_tokenizer_dispose_chains);
  });

  it('T0.1 injected_tokenizer_lifecycle_not_disposed', () => {
    // R1.4.x T0.1 (EC-1): when caller injects a tokenizer, the caller owns
    // its lifecycle — embedder.dispose() must NEVER call tokenizer.dispose().
    // Critical for R1.5 pipeline orchestrator where multiple embedders may
    // share one tiktoken instance.
    const client = fakeClient(async () => ({ data: [] }));
    const disposeSpy = vi.fn();
    const tokenizer: Tokenizer = {
      encode() {
        return [];
      },
      decode() {
        return '';
      },
      dispose: disposeSpy,
    };
    const e = createOpenAIEmbedder({ client, tokenizer });
    e.dispose?.();
    expect(disposeSpy).not.toHaveBeenCalled();
    recordScenarioPass(
      SCENARIO_TITLES.T0_1_injected_tokenizer_lifecycle_not_disposed,
    );
  });

  it('forwards EmbedOptions.signal to client.embeddings.create as request option', async () => {
    const client = fakeClient(async () => ({
      data: [{ embedding: [0] }],
    }));
    const e = createOpenAIEmbedder({ client });
    const controller = new AbortController();
    await e.embed('x', { signal: controller.signal });
    const secondArg = spyOf(client).mock.calls[0]?.[1];
    expect(secondArg).toMatchObject({ signal: controller.signal });
  });
});

describe('createOpenAIEmbedder gated live integration (T3.2)', () => {
  it.skipIf(!process.env['OPENAI_API_KEY'])(
    'cosine_self_similarity == 1.0 against real OpenAI API',
    async () => {
      const e = createOpenAIEmbedder({ model: 'text-embedding-3-small' });
      const v1 = await e.embed('LoopScaleRag determinism probe');
      const v2 = await e.embed('LoopScaleRag determinism probe');
      let dot = 0;
      let n1 = 0;
      let n2 = 0;
      for (let i = 0; i < v1.length; i++) {
        dot += v1[i]! * v2[i]!;
        n1 += v1[i]! * v1[i]!;
        n2 += v2[i]! * v2[i]!;
      }
      const cos = dot / (Math.sqrt(n1) * Math.sqrt(n2));
      expect(cos).toBeCloseTo(1.0, 5);
      e.dispose?.();
    },
    60000,
  );
});
