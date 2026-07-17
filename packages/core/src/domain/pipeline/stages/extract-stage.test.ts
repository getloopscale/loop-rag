import { describe, expect, it } from 'vitest';

import type { CachedExtraction, GraphEdgeInput, GraphEntityInput, GraphScope, GraphStore } from '../../graph-store/index.js';
import type { Extraction, GraphExtractor } from '../../extraction/index.js';

import { extractStage } from './extract-stage.js';

// ROADMAP-v6 M0 (T0.1) — the extract-stage must AWAIT the extractor so an async
// (LLM) GraphExtractor plugs in behind the same port. These tests use stubs only
// (no DB, no LLM): a stub pool returns one chunk, a stub store records upserts.

function stubPool(chunkText: string) {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: async (_sql: string, _params?: unknown[]): Promise<any> => ({
      rows: [
        { id: 'chk_1', text: chunkText, workspace_id: 'ws_1', collection_id: 'col_1' },
      ],
    }),
  };
}

function recordingStore(): { store: GraphStore; upserted: GraphEntityInput[] } {
  const upserted: GraphEntityInput[] = [];
  const store: GraphStore = {
    async upsertEntities(_scope: GraphScope, entities): Promise<Map<string, string>> {
      const map = new Map<string, string>();
      for (const e of entities) {
        upserted.push(e);
        map.set(e.normalizedName, `id_${e.normalizedName}`);
      }
      return map;
    },
    async upsertEdges(): Promise<number> {
      return 0;
    },
    async countByWorkspace(): Promise<{ entities: number; edges: number }> {
      return { entities: 0, edges: 0 };
    },
    async getCachedExtraction() {
      return null;
    },
    async putCachedExtraction() {
      /* no-op stub */
    },
    async listGraph() {
      return { nodes: [], edges: [] };
    },
  };
  return { store, upserted };
}

describe('extractStage — async extractor support (ROADMAP-v6 M0 T0.1)', () => {
  it('test_extract_stage_awaits_async_extractor', async () => {
    // An ASYNC extractor returning a Promise<Extraction>. If the stage did not
    // await, destructuring the promise would yield undefined and throw.
    const asyncExtractor: GraphExtractor = {
      extract(_text: string): Promise<Extraction> {
        return Promise.resolve({
          entities: [{ name: 'Ada', normalizedName: 'ada', mentionCount: 1 }],
          edges: [],
        });
      },
    };
    const { store, upserted } = recordingStore();
    const result = await extractStage(
      { extractor: asyncExtractor, graphStore: store, pool: stubPool('Ada Lovelace') as never },
      { doc_id: 'doc_1', collection_id: 'col_1' },
    );
    expect(result.entity_count).toBe(1);
    expect(upserted.map((e) => e.normalizedName)).toContain('ada');
  });

  it('test_extract_stage_threads_entity_type', async () => {
    // An entity carrying a `type` must reach the graph store as GraphEntityInput.type.
    const typedExtractor: GraphExtractor = {
      extract(_text: string): Promise<Extraction> {
        return Promise.resolve({
          entities: [{ name: 'Ada', normalizedName: 'ada', mentionCount: 1, type: 'person' }],
          edges: [],
        });
      },
    };
    const { store, upserted } = recordingStore();
    await extractStage(
      { extractor: typedExtractor, graphStore: store, pool: stubPool('Ada') as never },
      { doc_id: 'doc_1', collection_id: 'col_1' },
    );
    expect(upserted[0]?.type).toBe('person');
  });

  it('test_extract_stage_threads_edge_description', async () => {
    // ROADMAP-v6 M2 — an ExtractedEdge description must reach GraphEdgeInput.description.
    const describedExtractor: GraphExtractor = {
      extract(_text: string): Promise<Extraction> {
        return Promise.resolve({
          entities: [
            { name: 'Ada', normalizedName: 'ada', mentionCount: 1 },
            { name: 'Babbage', normalizedName: 'babbage', mentionCount: 1 },
          ],
          edges: [{ srcNormalizedName: 'ada', dstNormalizedName: 'babbage', weight: 5, description: 'worked with' }],
        });
      },
    };
    const edgeInputs: GraphEdgeInput[] = [];
    const store: GraphStore = {
      async upsertEntities(_s, entities): Promise<Map<string, string>> {
        const m = new Map<string, string>();
        for (const e of entities) m.set(e.normalizedName, `id_${e.normalizedName}`);
        return m;
      },
      async upsertEdges(_s, edges): Promise<number> {
        edgeInputs.push(...edges);
        return edges.length;
      },
      async countByWorkspace() {
        return { entities: 0, edges: 0 };
      },
      async getCachedExtraction() {
        return null;
      },
      async putCachedExtraction() {
        /* no-op */
      },
      async listGraph() {
        return { nodes: [], edges: [] };
      },
    };
    await extractStage(
      { extractor: describedExtractor, graphStore: store, pool: stubPool('Ada Babbage') as never },
      { doc_id: 'doc_1', collection_id: 'col_1' },
    );
    expect(edgeInputs[0]?.description).toBe('worked with');
  });
});

// ROADMAP-v6 M1 (T2.1) — the LLM cache path + fail-closed token ceiling.
function stubPoolMulti(texts: string[]) {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: async (): Promise<any> => ({
      rows: texts.map((t, i) => ({ id: `chk_${i}`, text: t, workspace_id: 'ws_1', collection_id: 'col_1' })),
    }),
  };
}

function cachingStore(): GraphStore {
  const cache = new Map<string, CachedExtraction>();
  return {
    async upsertEntities(_s: GraphScope, entities): Promise<Map<string, string>> {
      const m = new Map<string, string>();
      for (const e of entities) m.set(e.normalizedName, `id_${e.normalizedName}`);
      return m;
    },
    async upsertEdges(): Promise<number> {
      return 0;
    },
    async countByWorkspace() {
      return { entities: 0, edges: 0 };
    },
    async getCachedExtraction(scope, sha) {
      return cache.get(`${scope.collectionId}:${sha}`) ?? null;
    },
    async putCachedExtraction(scope, sha, ext) {
      cache.set(`${scope.collectionId}:${sha}`, ext);
    },
    async listGraph() {
      return { nodes: [], edges: [] };
    },
  };
}

/** A GraphExtractor that counts calls + writes token usage to `lastUsage`. */
function countingExtractor(lastUsage: { total: number }, tokensPerCall = 10) {
  let calls = 0;
  const extractor: GraphExtractor = {
    async extract(text: string): Promise<Extraction> {
      calls += 1;
      lastUsage.total = tokensPerCall;
      return { entities: [{ name: text, normalizedName: text.toLowerCase(), mentionCount: 1 }], edges: [] };
    },
  };
  return { extractor, calls: () => calls };
}

describe('extractStage — LLM cache + ceiling (ROADMAP-v6 M1 T2.1)', () => {
  it('test_extract_stage_reuses_cached_extraction_zero_llm', async () => {
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const deps = {
      extractor: c.extractor,
      graphStore: store,
      pool: stubPoolMulti(['Ada', 'Babbage']) as never,
      cacheKey: (t: string) => `sha_${t}`,
      lastUsage,
    };
    const first = await extractStage(deps, { doc_id: 'd', collection_id: 'col_1' });
    expect(first.generated).toBe(2);
    expect(first.reused).toBe(0);
    expect(c.calls()).toBe(2);

    // Second run over the same chunks → all reused, ZERO new LLM calls.
    const second = await extractStage(deps, { doc_id: 'd', collection_id: 'col_1' });
    expect(second.generated).toBe(0);
    expect(second.reused).toBe(2);
    expect(c.calls()).toBe(2); // unchanged — no new extract calls
    // The reused extraction still populates the graph (the cache-hit entities upsert).
    expect(second.entity_count).toBeGreaterThan(0);
  });

  it('test_changed_chunk_text_is_a_cache_miss_and_re_extracts', async () => {
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const base = {
      extractor: c.extractor,
      graphStore: store,
      cacheKey: (t: string) => `sha_${t}`,
      lastUsage,
    };
    await extractStage({ ...base, pool: stubPoolMulti(['Ada', 'Babbage']) as never }, { doc_id: 'd', collection_id: 'col_1' });
    expect(c.calls()).toBe(2);
    // One chunk's text changed → that chunk is a cache MISS (new call); the unchanged
    // chunk is reused. The negative twin of the zero-call re-ingest proof.
    const res = await extractStage(
      { ...base, pool: stubPoolMulti(['Ada', 'Babbage EDITED']) as never },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    expect(res.generated).toBe(1); // only the changed chunk re-extracted
    expect(res.reused).toBe(1); // the unchanged chunk served from cache
    expect(c.calls()).toBe(3); // exactly one new call
  });

  it('test_cache_hit_rate_is_reused_over_total', async () => {
    // ROADMAP-v8 M4 — one miss + one hit → cache_hit_rate === reused/(generated+reused) === 0.5.
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const base = { extractor: c.extractor, graphStore: store, cacheKey: (t: string) => `sha_${t}`, lastUsage };
    await extractStage({ ...base, pool: stubPoolMulti(['Ada', 'Babbage']) as never }, { doc_id: 'd', collection_id: 'col_1' });
    const res = await extractStage(
      { ...base, pool: stubPoolMulti(['Ada', 'Babbage EDITED']) as never },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    // Arrange gave 1 generated + 1 reused; Assert the computed ratio.
    expect(res.cache_hit_rate).toBe(0.5);
  });

  it('test_cache_hit_rate_undefined_when_no_chunks', async () => {
    // ROADMAP-v8 M4 — zero chunks processed → cache_hit_rate is undefined, NEVER NaN (no div-by-zero).
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const res = await extractStage(
      { extractor: c.extractor, graphStore: store, pool: stubPoolMulti([]) as never, cacheKey: (t: string) => `sha_${t}`, lastUsage },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    expect(res.cache_hit_rate).toBeUndefined();
    expect(Number.isNaN(res.cache_hit_rate as number)).toBe(false);
  });

  it('test_token_cap_zero_halts_before_the_first_extraction', async () => {
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const res = await extractStage(
      {
        extractor: c.extractor,
        graphStore: store,
        pool: stubPoolMulti(['A', 'B']) as never,
        cacheKey: (t: string) => `sha_${t}`,
        lastUsage,
        tokenCap: 0,
      },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    expect(res.halted).toBe(true);
    expect(res.generated).toBe(0); // cap 0 → nothing extracted
    expect(c.calls()).toBe(0);
  });

  it('test_empty_extraction_is_not_cached', async () => {
    const store = cachingStore();
    const lastUsage = { total: 0 };
    let calls = 0;
    // An extractor that always returns empty (simulates a degraded LLM failure).
    const emptyExtractor: GraphExtractor = {
      async extract(): Promise<Extraction> {
        calls += 1;
        lastUsage.total = 0;
        return { entities: [], edges: [] };
      },
    };
    const deps = {
      extractor: emptyExtractor,
      graphStore: store,
      pool: stubPoolMulti(['X']) as never,
      cacheKey: (t: string) => `sha_${t}`,
      lastUsage,
    };
    await extractStage(deps, { doc_id: 'd', collection_id: 'col_1' });
    // Empty was NOT cached → a re-run re-extracts (no poisoning), not a stale empty hit.
    const second = await extractStage(deps, { doc_id: 'd', collection_id: 'col_1' });
    expect(second.reused).toBe(0);
    expect(second.generated).toBe(1);
    expect(calls).toBe(2);
  });

  it('test_extract_stage_halts_fail_closed_on_token_cap', async () => {
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage, 10);
    // Cap of 10: the first chunk spends the budget (tokensUsed 0→10); the second
    // sees tokensUsed(10) >= cap(10) and halts fail-closed BEFORE any new LLM call.
    const res = await extractStage(
      {
        extractor: c.extractor,
        graphStore: store,
        pool: stubPoolMulti(['A', 'B', 'C']) as never,
        cacheKey: (t: string) => `sha_${t}`,
        lastUsage,
        tokenCap: 10,
      },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    expect(res.halted).toBe(true);
    expect(res.generated).toBe(1); // only the first chunk extracted before the cap
    expect(c.calls()).toBe(1);
  });

  it('test_heuristic_path_unchanged_when_no_cacheKey', async () => {
    // No cacheKey → no cache metrics, no cache calls (heuristic path preserved).
    const store = cachingStore();
    const lastUsage = { total: 0 };
    const c = countingExtractor(lastUsage);
    const res = await extractStage(
      { extractor: c.extractor, graphStore: store, pool: stubPoolMulti(['X']) as never },
      { doc_id: 'd', collection_id: 'col_1' },
    );
    expect(res.generated).toBeUndefined();
    expect(res.reused).toBeUndefined();
    expect(res.entity_count).toBe(1);
  });
});
