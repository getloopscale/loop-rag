/**
 * M22 T1.1 — the worker 'storing' stage runs cheap graph extraction ONLY when the flag +
 * deps are present, best-effort (a throwing extractor never aborts the stage). The pipeline
 * module is mocked so storeStage returns a stub without a real pool, and extractStage is a
 * spy (its real SQL path is covered by extract-stage.integration.test.ts + dogfood s015).
 */
import type * as RagPipeline from '@usetheo/rag/pipeline';
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@usetheo/rag/pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof RagPipeline>();
  return {
    ...actual,
    storeStage: vi.fn(async () => ({ chunk_count: 1, aborted: false })),
    extractStage: vi.fn(async () => ({ entity_count: 1, edge_count: 1 })),
  };
});

import { extractStage } from '@usetheo/rag/pipeline';
import { buildDefaultStageExecutor } from './worker-stage-executor.js';
import type { Document } from './server/store/documents-store.js';

const logger = { info: vi.fn(), error: vi.fn() };
const fakePool = {} as Pool;
const doc = { id: 'doc_1', collection_id: 'col_1', metadata: {} } as unknown as Document;
const ctx = { embedded: { chunks: [] } } as never;
const extractor = { extract: vi.fn(() => ({ entities: [], edges: [] })) };
const graphStore = { upsertEntities: vi.fn(), upsertEdges: vi.fn() };

beforeEach(() => vi.clearAllMocks());

describe('worker-stage-executor — graph extraction gate (M22 T1.1)', () => {
  it('runs extractStage in the storing stage when the flag + deps are present', async () => {
    const exec = buildDefaultStageExecutor({
      pool: fakePool,
      env: {},
      logger: logger,
      graphExtraction: true,
      extractor: extractor,
      graphStore: graphStore as never,
    });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    expect(extractStage).toHaveBeenCalledTimes(1);
    expect((extractStage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toMatchObject({ doc_id: 'doc_1', collection_id: 'col_1' });
  });

  it('does NOT run extraction when the flag is off (ingest byte-identical)', async () => {
    const exec = buildDefaultStageExecutor({ pool: fakePool, env: {}, logger: logger });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    expect(extractStage).not.toHaveBeenCalled();
  });

  it('is best-effort — a throwing extractStage does NOT abort the storing stage', async () => {
    (extractStage as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('extraction boom'));
    const exec = buildDefaultStageExecutor({
      pool: fakePool,
      env: {},
      logger: logger,
      graphExtraction: true,
      extractor: extractor,
      graphStore: graphStore as never,
    });
    const result = await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    // the stage still returns a stored outputRef — extraction failure never aborts ingest
    expect(result.outputRef).toContain('stored:doc_1');
    expect(logger.error).toHaveBeenCalled();
  });

  it('emits the graph_extraction_llm metric when the LLM extractor is active (ROADMAP-v6 M0 T3.1)', async () => {
    (extractStage as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ entity_count: 3, edge_count: 2 });
    const exec = buildDefaultStageExecutor({
      pool: fakePool,
      env: {},
      logger: logger,
      graphExtraction: true,
      graphExtractionLlm: true,
      extractor: extractor,
      graphStore: graphStore as never,
    });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    // Wiring pillar (c): the runtime metric is observable with the extracted counts.
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ graph_extraction_llm_entities: 3, graph_extraction_llm_edges: 2 }),
      '[graph-extract-llm] extracted',
    );
  });

  it('does NOT emit the LLM metric on the heuristic path', async () => {
    (extractStage as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ entity_count: 1, edge_count: 1 });
    const exec = buildDefaultStageExecutor({
      pool: fakePool,
      env: {},
      logger: logger,
      graphExtraction: true,
      extractor: extractor,
      graphStore: graphStore as never,
    });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), '[graph-extract-llm] extracted');
  });
});
