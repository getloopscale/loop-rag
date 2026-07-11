/**
 * M22 T1.1 — the worker 'storing' stage runs cheap graph extraction ONLY when the flag +
 * deps are present, best-effort (a throwing extractor never aborts the stage). The pipeline
 * module is mocked so storeStage returns a stub without a real pool, and extractStage is a
 * spy (its real SQL path is covered by extract-stage.integration.test.ts + dogfood s015).
 */
import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@usetheo/rag/pipeline', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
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
      env: {} as NodeJS.ProcessEnv,
      logger: logger as never,
      graphExtraction: true,
      extractor: extractor as never,
      graphStore: graphStore as never,
    });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    expect(extractStage).toHaveBeenCalledTimes(1);
    expect((extractStage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toMatchObject({ doc_id: 'doc_1', collection_id: 'col_1' });
  });

  it('does NOT run extraction when the flag is off (ingest byte-identical)', async () => {
    const exec = buildDefaultStageExecutor({ pool: fakePool, env: {} as NodeJS.ProcessEnv, logger: logger as never });
    await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    expect(extractStage).not.toHaveBeenCalled();
  });

  it('is best-effort — a throwing extractStage does NOT abort the storing stage', async () => {
    (extractStage as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('extraction boom'));
    const exec = buildDefaultStageExecutor({
      pool: fakePool,
      env: {} as NodeJS.ProcessEnv,
      logger: logger as never,
      graphExtraction: true,
      extractor: extractor as never,
      graphStore: graphStore as never,
    });
    const result = await exec('storing', doc, ctx, { checkpoint: undefined } as never);
    // the stage still returns a stored outputRef — extraction failure never aborts ingest
    expect(result.outputRef).toContain('stored:doc_1');
    expect(logger.error).toHaveBeenCalled();
  });
});
