/**
 * M5 rag-analytics — real-pgvector integration (T3.1 / Final Validation).
 * Proves: query_events rows persist via the pg sink; the persisted row carries
 * NO raw-text column (privacy by shape); aggregate() computes live counts +
 * percentiles + confidence distribution; empty window → zeros (EC-3).
 * Skips when LOOPKNOWLEDGE_PG_URI absent.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPostgresAnalyticsSink } from '../../src/server/store/analytics-sink-pg.js';
import type { QueryEvent } from '../../src/server/store/analytics-sink.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'ws_m5_analytics_test';

async function seedWorkspace(): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [WS, 'm5-test']);
  await pool.query('DELETE FROM query_events WHERE workspace_id = $1', [WS]);
}

function ev(over: Partial<QueryEvent> = {}): QueryEvent {
  return {
    workspace_id: WS,
    operation: 'retrieval',
    strategy: 'vector',
    top_k: 5,
    result_count: 3,
    empty_retrieval: false,
    latency_ms: 20,
    ...over,
  };
}

describeIntegration('AnalyticsSink pg (M5 real pgvector)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('integration_query_events_persist_without_text_column', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);

    await sink.record(ev({ operation: 'retrieval', result_count: 2, empty_retrieval: false }));
    await sink.record(ev({ operation: 'answer', result_count: 0, empty_retrieval: true, confidence: 'low', prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));

    // The persisted rows exist…
    const { rows } = await pool.query<{ operation: string }>(
      'SELECT operation FROM query_events WHERE workspace_id = $1 ORDER BY operation',
      [WS],
    );
    expect(rows.map((r) => r.operation)).toEqual(['answer', 'retrieval']);

    // …and the TABLE has NO raw-text column (privacy invariant, schema-enforced).
    const { rows: cols } = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'query_events'",
    );
    const names = cols.map((c) => c.column_name);
    for (const forbidden of ['query', 'question', 'text', 'answer', 'prompt', 'content']) {
      expect(names, `forbidden PII column ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('integration_aggregate_computes_live_summary', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);

    await sink.record(ev({ operation: 'retrieval', result_count: 5, empty_retrieval: false, latency_ms: 10 }));
    await sink.record(ev({ operation: 'retrieval', result_count: 0, empty_retrieval: true, latency_ms: 30 }));
    await sink.record(ev({ operation: 'answer', result_count: 2, empty_retrieval: false, latency_ms: 50, confidence: 'high' }));

    const summary = await sink.aggregate(WS, new Date(Date.now() - 60_000));
    expect(summary.totals.retrievals).toBe(2);
    expect(summary.totals.answers).toBe(1);
    expect(summary.totals.empty_retrieval_rate).toBeCloseTo(1 / 3, 2);
    expect(summary.latency.p50_ms).toBeGreaterThan(0);
    expect(summary.confidence.high).toBe(1);
  });

  it('integration_aggregate_empty_window_is_zeros', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);
    // Window starts in the future → no events → zeros (EC-3, percentile NULL→0).
    const summary = await sink.aggregate(WS, new Date(Date.now() + 60_000));
    expect(summary.totals.retrievals).toBe(0);
    expect(summary.latency.p50_ms).toBe(0);
    expect(summary.confidence.high).toBe(0);
    // ROADMAP-v7 M5 — empty window → safe router counters (no divide-by-zero).
    expect(summary.router).toEqual({ class_volume: {}, fallback_rate: 0, auto_global_success_rate: 0 });
  });

  it('integration_aggregate_reports_router_counters', async () => {
    // ROADMAP-v7 M5 — per-class volume + fallback rate + auto-global success rate over a mixed seed.
    const pool = await getPool();
    await seedWorkspace();
    const sink = createPostgresAnalyticsSink(pool);

    // 5 events: 3 global (1 fell back), 1 local_fact, 1 multi_hop (fell back via classifier error).
    await sink.record(ev({ query_router_class: 'global_sensemaking', strategy: 'global' }));
    await sink.record(ev({ query_router_class: 'global_sensemaking', strategy: 'global' }));
    await sink.record(ev({ query_router_class: 'global_sensemaking', strategy: 'vector', query_router_fallback: true, query_router_fallback_reason: 'retriever_empty' }));
    await sink.record(ev({ query_router_class: 'local_fact', strategy: 'hybrid' }));
    await sink.record(ev({ query_router_class: 'multi_hop', strategy: 'vector', query_router_fallback: true, query_router_fallback_reason: 'classifier_error' }));

    const s = await sink.aggregate(WS, new Date(Date.now() - 60_000));
    // Per-class volume — only non-zero classes surface.
    expect(s.router.class_volume).toEqual({ global_sensemaking: 3, local_fact: 1, multi_hop: 1 });
    // Fallback rate — 2 of 5 events fell back.
    expect(s.router.fallback_rate).toBeCloseTo(2 / 5, 4);
    // Auto-global success — 2 of 3 auto-selected global events did NOT fall back.
    expect(s.router.auto_global_success_rate).toBeCloseTo(2 / 3, 4);
  });

  // Issue #86 — per-tier ingest metering: recordIngest persists one row per document;
  // aggregateIngest computes per-tier count + avg latency + avg/total chunks, windowed + workspace-scoped.
  it('integration_record_ingest_and_aggregate_per_tier', async () => {
    const pool = await getPool();
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [WS, 'm86-test']);
    await pool.query('DELETE FROM ingest_events WHERE workspace_id = $1', [WS]);
    const sink = createPostgresAnalyticsSink(pool);

    // 2 fast docs (10 + 20 chunks; 100 + 200 ms) + 1 hi_res doc (5 chunks; 900 ms).
    await sink.recordIngest({ workspace_id: WS, collection_id: 'c1', ingest_mode: 'fast', mime: 'text/plain', chunk_count: 10, latency_ms: 100 });
    await sink.recordIngest({ workspace_id: WS, collection_id: 'c1', ingest_mode: 'fast', mime: 'text/plain', chunk_count: 20, latency_ms: 200 });
    await sink.recordIngest({ workspace_id: WS, collection_id: 'c1', ingest_mode: 'hi_res', mime: 'application/pdf', chunk_count: 5, latency_ms: 900 });

    const m = await sink.aggregateIngest(WS, new Date(Date.now() - 60_000));
    expect(m.total_documents).toBe(3);
    // fast: 2 docs, avg latency (100+200)/2=150, avg chunks 15, total 30
    expect(m.by_tier['fast']).toEqual({ count: 2, avg_latency_ms: 150, avg_chunk_count: 15, total_chunks: 30 });
    // hi_res: 1 doc, latency 900, 5 chunks
    expect(m.by_tier['hi_res']).toEqual({ count: 1, avg_latency_ms: 900, avg_chunk_count: 5, total_chunks: 5 });

    // Workspace-scoped: a different workspace sees an empty window (no cross-tenant leak).
    const leaked = await sink.aggregateIngest('ws_m86_other', new Date(Date.now() - 60_000));
    expect(leaked.total_documents).toBe(0);
    expect(leaked.by_tier).toEqual({});

    // Empty window (future `since`) → zeros, never nulls (EC-3).
    const empty = await sink.aggregateIngest(WS, new Date(Date.now() + 60_000));
    expect(empty.total_documents).toBe(0);
    expect(empty.by_tier).toEqual({});

    await pool.query('DELETE FROM ingest_events WHERE workspace_id = $1', [WS]);
  });

  // ROADMAP-v8 M7 — per-collection scale observability reads the persisted columns + is workspace-scoped.
  it('integration_aggregate_scale_reads_persisted_columns_and_is_workspace_scoped', async () => {
    const pool = await getPool();
    await seedWorkspace();
    const CID = `col_m7_scale_${Date.now()}`;
    const OTHER_WS = 'ws_m7_other';
    // Clean any prior rows for this collection across the 4 tables.
    for (const t of ['graph_extraction_cache', 'graph_communities', 'chunks', 'documents']) {
      await pool.query(`DELETE FROM ${t} WHERE collection_id = $1`, [CID]);
    }
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [OTHER_WS, 'm7-other']);
    await pool.query(
      `INSERT INTO collections (id, workspace_id, name, is_default, context_aware) VALUES ($1,$2,$3,false,false) ON CONFLICT DO NOTHING`,
      [CID, WS, 'm7-scale'],
    );
    // 1 document (2048 bytes), 3 chunks (embedding nullable), communities at levels 0+1, extraction 1234 tokens.
    await pool.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, metadata, errors, sha256_hash, size_bytes)
       VALUES ($1,$2,$3,'ready','doc-m7','raw','{}'::jsonb,ARRAY[]::text[],'sha_m7',2048)`,
      ['doc_m7', WS, CID],
    );
    for (let i = 0; i < 3; i++) {
      await pool.query(
        `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, workspace_id, content_type)
         VALUES ($1,'doc_m7',$2,$3,$4,'{}'::jsonb,$5,'text')`,
        [`chunk_m7_${i}`, CID, i, `chunk text ${i}`, WS],
      );
    }
    await pool.query(
      `INSERT INTO graph_communities (id, workspace_id, collection_id, community_key, level, size)
       VALUES ('gc_m7_0',$1,$2,'0:a',0,5), ('gc_m7_1',$1,$2,'0:b',0,3), ('gc_m7_2',$1,$2,'1:a',1,2)`,
      [WS, CID],
    );
    await pool.query(
      `INSERT INTO graph_extraction_cache (id, workspace_id, collection_id, extraction_sha, entities, edges, tokens)
       VALUES ('gec_m7',$1,$2,'sha_m7','[]'::jsonb,'[]'::jsonb,1234)`,
      [WS, CID],
    );

    const sink = createPostgresAnalyticsSink(pool);
    const scale = await sink.aggregateScale(WS, CID);
    // corpus size from persisted columns
    expect(scale.collection_id).toBe(CID);
    expect(scale.corpus.documents).toBe(1);
    expect(scale.corpus.chunks).toBe(3);
    expect(scale.corpus.size_bytes).toBe(2048);
    // community count/level: 3 total, max level 1, per-level {0:2, 1:1}
    expect(scale.communities.total).toBe(3);
    expect(scale.communities.max_level).toBe(1);
    expect(scale.communities.per_level).toEqual({ '0': 2, '1': 1 });
    // extraction token cost
    expect(scale.extraction.tokens).toBe(1234);

    // Workspace-scoped: a DIFFERENT workspace reading the SAME collection_id sees zeros (no cross-tenant leak).
    const leaked = await sink.aggregateScale(OTHER_WS, CID);
    expect(leaked.corpus.documents).toBe(0);
    expect(leaked.corpus.chunks).toBe(0); // the chunk COUNT must not leak cross-tenant either (review F1)
    expect(leaked.communities.total).toBe(0);
    expect(leaked.extraction.tokens).toBe(0);

    // cleanup
    for (const t of ['graph_extraction_cache', 'graph_communities', 'chunks', 'documents']) {
      await pool.query(`DELETE FROM ${t} WHERE collection_id = $1`, [CID]);
    }
    await pool.query('DELETE FROM collections WHERE id = $1', [CID]);
  });
});
