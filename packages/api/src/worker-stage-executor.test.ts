/**
 * Unit tests for worker-stage-executor.ts — closes F-tests-6 / F-wire-6 /
 * F-dom-pipe-5 cluster (review HIGH).
 *
 * Plan: r4-api-worker-pipeline-wiring v1.2
 *
 * Scope:
 *   - F-inf-4 — parsePositiveEnv throws on invalid env (rate / burst)
 *   - F-dom-pipe-4 — parsing stage passes Buffer (not string) to TXT loader
 *   - EC-5 — switch dispatching with unknown stage name throws
 *   - parsing throws when source_type !== 'raw'
 *   - parsing throws when doc.metadata.raw_content is missing or non-string
 *   - embedding throws when ctx.chunked is missing
 *   - storing throws when ctx.embedded is missing
 *   - embedder selection: OpenAI when OPENAI_API_KEY set, stub otherwise
 *
 * Strategy: the executor is built via dependency injection (`pool`, `env`,
 * `logger`). For unit-level coverage we DON'T need real Postgres or real
 * embedding HTTP — we test the dispatch decision tree, the env-validation
 * gate, the type-contract gate at the parsing stage, and the embedder-
 * selection branch. Integration coverage for the storeStage write path
 * lives in store-stage.integration.test.ts (BLOCKER absorption).
 */
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Embedder } from 'looprag-core/embedders';

import { buildDefaultStageExecutor } from './worker-stage-executor.js';
import type { DrainLogger } from './server/queue/graceful-drain.js';
import type { Document } from './server/store/documents-store.js';

interface SpyLogger extends DrainLogger {
  info: ReturnType<typeof vi.fn<(obj: object, msg: string) => void>>;
  error: ReturnType<typeof vi.fn<(obj: object, msg: string) => void>>;
}

function silentLogger(): SpyLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

// Minimal pool surrogate — buildDefaultStageExecutor does NOT touch the
// pool until the 'storing' stage runs. For unit coverage of the dispatch
// table + env gate + parsing branch we can pass a cast-as-Pool object;
// the storing branch is covered by store-stage.integration.test.ts.
function fakePool(): Pool {
  return {} as Pool;
}

function makeDoc(
  overrides: Partial<{
    id: string;
    collection_id: string;
    source_type: 'raw' | 'url' | 'wiki';
    name: string;
    metadata: Record<string, unknown>;
    source_uri: string | null;
  }> = {},
): Document {
  return {
    id: overrides.id ?? 'doc_test',
    workspace_id: 'default',
    collection_id: overrides.collection_id ?? 'col_test',
    status: 'processing',
    name: overrides.name ?? 'unit.txt',
    source_type: overrides.source_type ?? 'raw',
    source_uri: overrides.source_uri ?? 'inline://test',
    sha256_hash: 'sha-unit',
    idempotency_key: null,
    external_id: null,
    version: 1,
    metadata: overrides.metadata ?? { raw_content: 'hello world' },
    created_at: '2026-06-06T00:00:00.000Z',
    updated_at: '2026-06-06T00:00:00.000Z',
  };
}

describe('worker-stage-executor — F-inf-4 env-knob validation', () => {
  it('accepts default values when env vars are unset', () => {
    expect(() =>
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: {},
        logger: silentLogger(),
      }),
    ).not.toThrow();
  });

  it('throws fail-fast when LOOPRAG_EMBED_RPM is non-numeric (typo)', () => {
    expect(() =>
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: { LOOPRAG_EMBED_RPM: 'abc' },
        logger: silentLogger(),
      }),
    ).toThrow(/LOOPRAG_EMBED_RPM='abc'/);
  });

  it('throws fail-fast when LOOPRAG_EMBED_BURST is zero', () => {
    expect(() =>
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: { LOOPRAG_EMBED_BURST: '0' },
        logger: silentLogger(),
      }),
    ).toThrow(/LOOPRAG_EMBED_BURST='0'/);
  });

  it('throws fail-fast when LOOPRAG_EMBED_RPM is negative', () => {
    expect(() =>
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: { LOOPRAG_EMBED_RPM: '-100' },
        logger: silentLogger(),
      }),
    ).toThrow(/LOOPRAG_EMBED_RPM='-100'/);
  });

  it('accepts valid positive integer override', () => {
    expect(() =>
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: {
          LOOPRAG_EMBED_RPM: '500',
          LOOPRAG_EMBED_BURST: '20',
        },
        logger: silentLogger(),
      }),
    ).not.toThrow();
  });
});

describe('worker-stage-executor — embedder selection branch', () => {
  it('logs stub embedder wired when OPENAI_API_KEY is absent', () => {
    const logger = silentLogger();
    buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger,
    });
    const infoCalls = logger.info.mock.calls;
    expect(infoCalls.length).toBeGreaterThan(0);
    const [meta, msg] = infoCalls[0] ?? [];
    expect(typeof meta).toBe('object');
    expect(meta).toHaveProperty('provider');
    expect(typeof msg).toBe('string');
    expect(msg).toMatch(/embedder wired \(stub\)/);
  });

  it('logs openai embedder wired when OPENAI_API_KEY is set', () => {
    // createOpenAIEmbedder reads process.env['OPENAI_API_KEY'] directly
    // for SDK client construction (see openai-embedder.ts:152). The
    // executor's branch decision reads deps.env. They MUST match for
    // production runs; the test mirrors that contract via vi.stubEnv.
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    try {
      const logger = silentLogger();
      buildDefaultStageExecutor({
        pool: fakePool(),
        env: { OPENAI_API_KEY: 'sk-test' },
        logger,
      });
      const infoCalls = logger.info.mock.calls;
      expect(infoCalls.length).toBeGreaterThan(0);
      const [meta, msg] = infoCalls[0] ?? [];
      expect(typeof meta).toBe('object');
      expect(meta).toHaveProperty('provider');
      expect(typeof msg).toBe('string');
      expect(msg).toMatch(/embedder wired \(openai\)/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('treats empty-string OPENAI_API_KEY as absent (stub embedder)', () => {
    const logger = silentLogger();
    buildDefaultStageExecutor({
      pool: fakePool(),
      env: { OPENAI_API_KEY: '' },
      logger,
    });
    const infoCalls = logger.info.mock.calls;
    expect(infoCalls.length).toBeGreaterThan(0);
    const [meta, msg] = infoCalls[0] ?? [];
    expect(typeof meta).toBe('object');
    expect(meta).toHaveProperty('provider');
    expect(typeof msg).toBe('string');
    expect(msg).toMatch(/embedder wired \(stub\)/);
  });
});

describe('worker-stage-executor — parsing stage', () => {
  let executor: ReturnType<typeof buildDefaultStageExecutor>;

  beforeEach(() => {
    executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
    });
  });

  it('throws when source_type is url WITHOUT pre-fetched raw_content', async () => {
    const doc = makeDoc({
      source_type: 'url',
      source_uri: 'https://example.com/doc.txt',
      metadata: {},
    });
    await expect(
      executor('parsing', doc, {}, undefined),
    ).rejects.toThrow(/requires pre-fetched/);
  });

  // F#2 (code review 2026-06-13): the handler pre-fetches URL content and
  // persists it as metadata.raw_content; the worker then parses it like any
  // raw doc (it never fetches URLs itself). Previously every URL ingest job
  // was rejected and the document transitioned to 'failed'.
  it('F#2 — parses source_type=url when metadata.raw_content is pre-fetched', async () => {
    const doc = makeDoc({
      source_type: 'url',
      source_uri: 'https://example.com/doc.txt',
      metadata: { raw_content: 'fetched url body one two three' },
    });
    const result = await executor('parsing', doc, {}, undefined);
    expect(result.ctx).toHaveProperty('parsed');
    expect(result.ctx).toHaveProperty('chunked');
    expect(result.outputRef).toMatch(/^parsed:doc_test:/);
  });

  // ROADMAP-v2 M3 — a hi-res upload persists structured chunks in
  // metadata.loaded_chunks; the parsing stage MUST replay them (preserving
  // per-chunk content_type) instead of re-parsing the flattened raw_content.
  it('M3 — replays metadata.loaded_chunks, preserving per-chunk content_type', async () => {
    const loaded = JSON.stringify([
      { text: 'intro prose about the quarter', meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } },
      {
        text: '| Division | Revenue |\n| --- | --- |\n| Poseidon | 42 |',
        meta: { sourceUri: 'memory://buffer', chunkIndex: 1, contentType: 'table', table: { rows: [['Division', 'Revenue'], ['Poseidon', '42']] } },
      },
      { text: 'logo ocr text', meta: { sourceUri: 'memory://buffer', chunkIndex: 2, contentType: 'image' } },
    ]);
    const doc = makeDoc({
      source_type: 'raw',
      // raw_content is the flattened fallback; loaded_chunks drives the replay.
      metadata: { raw_content: 'intro prose about the quarter\n...\nlogo ocr text', loaded_chunks: loaded },
    });
    const result = await executor('parsing', doc, {}, undefined);
    const chunked = result.ctx.chunked as { fragments: { meta: { contentType?: string } }[] };
    const types = new Set(chunked.fragments.map((f) => f.meta.contentType));
    expect(types.has('table')).toBe(true);
    expect(types.has('image')).toBe(true);
    // the intro text fragment carries no contentType (→ text)
    expect(chunked.fragments.some((f) => f.meta.contentType === undefined)).toBe(true);
  });

  it('throws when doc.metadata.raw_content is missing', async () => {
    const doc = makeDoc({ source_type: 'raw', metadata: {} });
    await expect(
      executor('parsing', doc, {}, undefined),
    ).rejects.toThrow(/raw_content is missing or non-string/);
  });

  it('throws when doc.metadata.raw_content is non-string', async () => {
    const doc = makeDoc({
      source_type: 'raw',
      metadata: { raw_content: 42 },
    });
    await expect(
      executor('parsing', doc, {}, undefined),
    ).rejects.toThrow(/raw_content is missing or non-string/);
  });

  it('parsing returns ParsedDoc + ChunkedDoc envelopes in ctx', async () => {
    const doc = makeDoc({
      source_type: 'raw',
      metadata: { raw_content: 'one two three four' },
    });
    const result = await executor('parsing', doc, {}, undefined);
    expect(result.ctx).toHaveProperty('parsed');
    expect(result.ctx).toHaveProperty('chunked');
    expect(result.outputRef).toMatch(/^parsed:doc_test:/);
  });

  // F-dom-pipe-NEW-1 absorbed (re-review HIGH): defense-in-depth
  // zero-fragment guard at the worker. The handler validates empty
  // body.content at the boundary (returns 422 empty_content), but if
  // ANY future code path bypasses the handler validation (custom
  // executor swap, direct queue.send, etc.), the worker's chunker
  // contract per chunk-stage.ts:9-11 says "zero chunks is an error"
  // — we throw here so the catch lane in worker.ts transitions to
  // 'failed' honestly instead of silently transitioning to 'ready'
  // with no content (the placeholder-fake-ready failure mode plan
  // Risk 7 exists to eliminate).
  it('F-dom-pipe-NEW-1 — parsing throws when chunked.fragments.length === 0 (empty content)', async () => {
    const doc = makeDoc({
      source_type: 'raw',
      // Empty content bypasses the handler ONLY if a future code
      // path calls the executor directly without the handler check.
      // The unit test exercises the worker's defense-in-depth guard.
      metadata: { raw_content: '' },
    });
    await expect(
      executor('parsing', doc, {}, undefined),
    ).rejects.toThrow(/parsing produced zero fragments/);
  });
});

describe('worker-stage-executor — embedding stage precondition', () => {
  it('throws when ctx.chunked is missing (parsing did not run)', async () => {
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
    });
    const doc = makeDoc();
    await expect(
      executor('embedding', doc, {}, undefined),
    ).rejects.toThrow(/embedding stage requires ctx.chunked/);
  });

  // F-dom-pipe-PASS2-2 absorbed (re-review v1.5 MEDIUM): EMBEDDINGS_DIM
  // parity guard at worker-stage-executor.ts:188-194 throws when the
  // embedder returns wrong-dim vectors. Currently unreachable in
  // production paths (stub hardcodes 1536; OpenAI text-embedding-3-small
  // default is 1536) so this test is marked it.todo. To make it real,
  // the executor would need an injectable embedder (today it constructs
  // internally per OPENAI_API_KEY presence). Sibling lib-side guard at
  // ingest.ts:97 IS tested at ingest.test.ts:212-222 — that test gives
  // parity coverage for the contract. Promotion trigger: when
  // r4-api-embedder-swap-matryoshka backlog ships (allowing per-request
  // dim override), this guard becomes reachable AND testable via the
  // injected embedder slot the swap slice would add.
  it.todo('F-dom-pipe-PASS2-2 — EMBEDDINGS_DIM=1536 parity guard fires on wrong-dim embedder');
});

/**
 * v9-M3 review F-conc-3 — the ingest path had NO bound on a parked caller.
 *
 * `cockatiel`'s half-open parks every caller beyond the single probe on
 * `state.decision.promise` (`dist/CircuitBreakerPolicy.js:194`), and that await is NOT
 * signal-aware — the abort is only re-checked AFTER the decision resolves. So a hung
 * probe holds every other caller indefinitely, and handing the stage an `AbortSignal`
 * does not free them. `/v1/answers` is covered because it RACES its pipeline against a
 * deadline (`request-deadline.ts`); the ingest worker had no race, no `expireInSeconds`
 * and no `clientOptions.timeout`, so its only bound was the OpenAI SDK's 600 s default
 * multiplied by that SDK's own retries.
 *
 * The test therefore drives a HANGING call, not a slow one: a promise that never settles
 * is the only shape that distinguishes "bounded" from "eventually returns".
 */
describe('worker-stage-executor — embedding deadline (review F-conc-3)', () => {
  /** An embedder whose batch call never settles — the parked-caller shape. */
  function hangingEmbedder(): Embedder {
    return {
      provider: 'stub',
      model: 'hanging',
      embed: () => new Promise<number[]>(() => undefined),
      embedBatch: () => new Promise<number[][]>(() => undefined),
    } as unknown as Embedder;
  }

  async function chunkedCtx(): Promise<{ chunked: unknown }> {
    const executor = buildDefaultStageExecutor({ pool: fakePool(), env: {}, logger: silentLogger() });
    const doc = makeDoc({ source_type: 'raw', metadata: { raw_content: 'one two three four' } });
    const { ctx } = await executor('parsing', doc, {}, undefined);
    return ctx as { chunked: unknown };
  }

  it('test_ingest_embedding_stage_is_bounded_when_the_call_never_returns', async () => {
    const logger = silentLogger();
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: { LOOPRAG_INGEST_EMBED_DEADLINE_MS: '60' },
      logger,
      embedder: hangingEmbedder(),
    });
    const ctx = await chunkedCtx();

    // If the stage were unbounded this rejects only when vitest kills the test.
    await expect(
      executor('embedding', makeDoc(), ctx, undefined),
    ).rejects.toThrow(/deadline/i);

    // Wiring-triad pillar (c): the ceiling firing must be VISIBLE. The worker re-throws
    // the stage error to pg-boss without logging it, so this line is the only place an
    // operator can tell a hung provider from a bad payload.
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'embedding', reason: 'deadline_exceeded', deadline_ms: 60 }),
      'ingest_stage_deadline',
    );
  });

  it('an abort signal alone would not have been a ceiling — the deadline fires regardless', async () => {
    // The negative case that names WHY a race was chosen over "just pass the signal
    // down": the caller here supplies a signal that never aborts, so nothing but the
    // stage's own deadline can end the call.
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: { LOOPRAG_INGEST_EMBED_DEADLINE_MS: '60' },
      logger: silentLogger(),
      embedder: hangingEmbedder(),
    });
    const ctx = await chunkedCtx();
    const neverAborts = new AbortController();

    await expect(
      executor('embedding', makeDoc(), ctx, { signal: neverAborts.signal }),
    ).rejects.toThrow(/deadline/i);
  });

  it('a healthy embedding call is untouched by the deadline', async () => {
    // The guardrail: a ceiling that bites normal traffic is worse than no ceiling.
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
      embedder: {
        provider: 'stub',
        model: 'fast',
        embed: () => Promise.resolve(new Array(1536).fill(0.1) as number[]),
        embedBatch: (texts: string[]) =>
          Promise.resolve(texts.map(() => new Array(1536).fill(0.1) as number[])),
      } as unknown as Embedder,
    });
    const ctx = await chunkedCtx();

    const { outputRef } = await executor('embedding', makeDoc(), ctx, undefined);
    expect(outputRef).toMatch(/^embedded:doc_test:/);
  });
});

describe('worker-stage-executor — storing stage precondition', () => {
  it('throws when ctx.embedded is missing (embedding did not run)', async () => {
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
    });
    const doc = makeDoc();
    await expect(
      executor('storing', doc, {}, undefined),
    ).rejects.toThrow(/storing stage requires ctx.embedded/);
  });
});

describe('worker-stage-executor — EC-5 default branch', () => {
  it("throws on unknown stage name (TypeScript 'never' exhaustiveness check)", async () => {
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
    });
    const doc = makeDoc();
    // Cast to bypass TS exhaustiveness — runtime check is what we're after.
    await expect(
      executor('unknown-stage' as 'parsing', doc, {}, undefined),
    ).rejects.toThrow(/unknown stage unknown-stage/);
  });

  it("throws on 'pending' stage (unreachable in practice; exhaustiveness shape)", async () => {
    const executor = buildDefaultStageExecutor({
      pool: fakePool(),
      env: {},
      logger: silentLogger(),
    });
    const doc = makeDoc();
    await expect(
      executor('pending', doc, {}, undefined),
    ).rejects.toThrow(/unexpected stage='pending'/);
  });
});

describe('worker-stage-executor — injectable embedder (r4-api-dogfood-live-foundation T1.2)', () => {
  it('test_executor_uses_injected_embedder_when_provided', () => {
    const injected: Embedder = {
      provider: 'stub',
      model: 'injected-marker',
      embed: () => Promise.resolve([0.1]),
      embedBatch: (texts: string[]) => Promise.resolve(texts.map(() => [0.1])),
    };
    const logger = silentLogger();
    buildDefaultStageExecutor({ pool: fakePool(), env: {}, logger, embedder: injected });
    // The executor logs the resolved embedder identity on build.
    const logged = logger.info.mock.calls.find((c) => (c[0] as { model?: string }).model === 'injected-marker');
    expect(logged).toBeDefined();
  });

  it('test_executor_falls_back_to_selectEmbedder_when_absent', () => {
    const logger = silentLogger();
    // No embedder + no OPENAI_API_KEY → selectEmbedder returns the stub (model 'stub').
    buildDefaultStageExecutor({ pool: fakePool(), env: {}, logger });
    const logged = logger.info.mock.calls.find((c) => (c[0] as { model?: string }).model === 'stub');
    expect(logged).toBeDefined();
  });
});

describe('worker-stage-executor: the page that keeps an empty wiki folder visible', () => {
  const embedBatch = vi.fn(() => Promise.resolve([] as number[][]));
  const executor = buildDefaultStageExecutor({
    pool: fakePool(),
    env: {},
    logger: silentLogger(),
    embedder: { provider: 'spy', model: 'spy', embedBatch } as unknown as Embedder,
  });

  it.each(['.keep', 'api/.keep'])('gives %s no passages and computes no embedding', async (name) => {
    const doc = makeDoc({ source_type: 'wiki', name, metadata: { raw_content: 'Folder marker for api' } });
    const parsed = await executor('parsing', doc, {}, undefined);
    expect((parsed.ctx.chunked as { fragments: unknown[] }).fragments).toEqual([]);
    const embedded = await executor('embedding', doc, parsed.ctx, undefined);
    expect((embedded.ctx.embedded as { vectors: unknown[] }).vectors).toEqual([]);
    expect(embedBatch).not.toHaveBeenCalled();
  });

  it.each([
    ['a file with the same name', 'raw' as const, 'api/.keep'],
    ['a page whose name only ends alike', 'wiki' as const, 'housekeeping.keep'],
  ])('keeps the passages of %s', async (_case, source_type, name) => {
    const doc = makeDoc({ source_type, name, metadata: { raw_content: 'Real text.' } });
    const parsed = await executor('parsing', doc, {}, undefined);
    expect((parsed.ctx.chunked as { fragments: unknown[] }).fragments).toHaveLength(1);
  });
});
