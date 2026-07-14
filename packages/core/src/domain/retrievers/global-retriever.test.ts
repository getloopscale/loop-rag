import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { Embedder } from '../embedders/index.js';

import { createGlobalRetriever } from './global-retriever.js';
import { RetrieverError } from './types.js';
import { EMBEDDINGS_DIM } from './vector-retriever.js';

const params = { query: 'themes?', top_k: 8, strategy: 'global' as const, rerank: false, recency_bias: false, workspaceId: 'ws1', collection: 'col1' };

function fakeEmbedder(dim = EMBEDDINGS_DIM): Embedder {
  return {
    provider: 'stub',
    model: 'fake',
    embed: async () => Array.from({ length: dim }, () => 0.1),
    embedBatch: async () => [],
  };
}

/** Fake pool: returns report rows for the cosine query, doc rows for the representative-doc query. */
const CHK = (n: number) => `chk_${String(n).padStart(24, '0')}`; // valid chk_[a-z0-9]{24}

function fakePool(opts: { reports: { id: string; text: string; community_key: string; source_chunk_ids: string[]; score: number }[]; docFor?: (chunkIds: string[]) => { document_id: string; document_name: string; n: string; rep_chunk_id: string }[] }) {
  const query = vi.fn(async (sql: string, args?: unknown[]) => {
    if (sql.includes('FROM graph_communities')) return { rows: opts.reports, rowCount: opts.reports.length };
    if (sql.includes('FROM chunks')) {
      const rows = opts.docFor
        ? opts.docFor((args?.[0] as string[]) ?? [])
        : [{ document_id: 'doc-1', document_name: 'Doc 1', n: '3', rep_chunk_id: CHK(1) }];
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  });
  return { pool: { query } as unknown as Pool, query };
}

describe('createGlobalRetriever', () => {
  it('retrieve_returns_reports_ranked_by_cosine_as_scored_chunks', async () => {
    const { pool } = fakePool({
      reports: [
        { id: 'c0', text: 'Theme A summary', community_key: '0:0', source_chunk_ids: ['ch1'], score: 0.9 },
        { id: 'c1', text: 'Theme B summary', community_key: '0:1', source_chunk_ids: ['ch2'], score: 0.7 },
      ],
    });
    const out = await createGlobalRetriever({ pool, embedder: fakeEmbedder() }).retrieve(params);
    expect(out).toHaveLength(2);
    expect(out[0]!.text).toBe('Theme A summary');
    expect(out[0]!.score).toBeCloseTo(0.9, 5);
    expect(out[0]!.index).toBe(-1); // report is not a positional chunk
    expect(out[0]!.document_id).toBe('doc-1'); // mapped to representative source doc
  });

  it('test_global_retriever_defaults_to_level_zero', async () => {
    // ROADMAP-v8 M5 — the DEFAULT (no allLevels) MUST keep the production `c.level = 0` filter.
    const { pool, query } = fakePool({ reports: [] });
    await createGlobalRetriever({ pool, embedder: fakeEmbedder() }).retrieve(params);
    const sql = String(query.mock.calls.find((c) => String(c[0]).includes('FROM graph_communities'))![0]);
    expect(sql).toContain('c.level = 0');
  });

  it('test_global_retriever_all_levels_drops_level_filter', async () => {
    // ROADMAP-v8 M5 — allLevels:true retrieves ALL Louvain levels (no `c.level = 0` filter).
    const { pool, query } = fakePool({ reports: [] });
    await createGlobalRetriever({ pool, embedder: fakeEmbedder(), allLevels: true }).retrieve(params);
    const sql = String(query.mock.calls.find((c) => String(c[0]).includes('FROM graph_communities'))![0]);
    expect(sql).not.toContain('c.level = 0');
  });

  it('maps_report_to_representative_document_with_most_provenance_chunks', async () => {
    const { pool } = fakePool({
      reports: [{ id: 'c0', text: 'S', community_key: '0:0', source_chunk_ids: ['ch1', 'ch2', 'ch3'], score: 0.8 }],
      docFor: () => [
        { document_id: 'doc-major', document_name: 'Major', n: '2', rep_chunk_id: CHK(9) },
        { document_id: 'doc-minor', document_name: 'Minor', n: '1', rep_chunk_id: CHK(10) },
      ],
    });
    const out = await createGlobalRetriever({ pool, embedder: fakeEmbedder() }).retrieve(params);
    expect(out[0]!.document_id).toBe('doc-major'); // ORDER BY count DESC → first row is representative
    expect((out[0]!.metadata as { source_document_ids: string[] }).source_document_ids).toEqual(['doc-major', 'doc-minor']);
  });

  it('skips_a_report_whose_source_documents_are_gone', async () => {
    const { pool } = fakePool({
      reports: [{ id: 'c0', text: 'S', community_key: '0:0', source_chunk_ids: ['ch-gone'], score: 0.8 }],
      docFor: () => [], // no docs resolve
    });
    const out = await createGlobalRetriever({ pool, embedder: fakeEmbedder() }).retrieve(params);
    expect(out).toEqual([]);
  });

  it('top_k_zero_returns_empty_without_embedding', async () => {
    const embedder = fakeEmbedder();
    const spy = vi.spyOn(embedder, 'embed');
    const { pool } = fakePool({ reports: [] });
    const out = await createGlobalRetriever({ pool, embedder }).retrieve({ ...params, top_k: 0 });
    expect(out).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('embed_dimension_mismatch_raises_RetrieverError', async () => {
    const { pool } = fakePool({ reports: [] });
    await expect(
      createGlobalRetriever({ pool, embedder: fakeEmbedder(128) }).retrieve(params),
    ).rejects.toBeInstanceOf(RetrieverError);
  });

  it('db_failure_raises_RetrieverError', async () => {
    const pool = { query: () => Promise.reject(new Error('boom')) } as unknown as Pool;
    await expect(
      createGlobalRetriever({ pool, embedder: fakeEmbedder() }).retrieve(params),
    ).rejects.toBeInstanceOf(RetrieverError);
  });
});
