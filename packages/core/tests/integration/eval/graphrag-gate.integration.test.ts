/**
 * ROADMAP.md M20 T1.2 — THE GATE (blueprint ADR D3). Re-runs the M19 stratified harness
 * with the graph retriever and compares per-stratum against the committed baseline.
 * A strictly-better relational stratum ⇒ GO; otherwise NO-GO. Writes the verdict record.
 * Real Postgres (gated on LOOPKNOWLEDGE_PG_URI); deterministic (no OpenAI).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { createHeuristicExtractor } from '../../../src/domain/extraction/index.js';
import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import type { EvalReport } from '../../../src/domain/eval/index.js';
import { extractStage } from '../../../src/domain/pipeline/index.js';
import { createGraphRetriever } from '../../../src/domain/retrievers/index.js';
import { runGraphragBaseline } from '../../../eval/run-graphrag-baseline.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';
import { CORPUS } from './graphrag-corpus.js';

const BASELINE_PATH = fileURLToPath(
  new URL('../../../eval/baselines/graphrag-stage1-baseline.json', import.meta.url),
);
const GATE_RECORD = fileURLToPath(
  new URL('../../../../../.claude/knowledge-base/audits/graphrag-stage2-gate-2026-07-10.txt', import.meta.url),
);

async function seedAndExtract(pool: Pool): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', [
    'default',
    'Default',
  ]);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const store = createGraphStore(pool);
  const extractor = createHeuristicExtractor();
  for (const doc of CORPUS) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, workspace_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1,$2,'default','ready','done',$3,'raw','inline://x',0,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
      [doc.id, collectionId, `${doc.id}.txt`],
    );
    const chunk = makeChunkRow(doc.id, collectionId, 0, doc.text);
    await pool.query(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count) VALUES ($1,$2,'default',$3,0,$4,$5,$6)`,
      [chunk.id, doc.id, collectionId, doc.text, JSON.stringify(chunk.metadata), chunk.token_count],
    );
    // Populate the graph exactly as ingest would.
    await extractStage({ extractor, graphStore: store, pool }, { doc_id: doc.id, collection_id: collectionId });
  }
}

describeIntegration('GraphRAG Stage 2 gate (M20 T1.2)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('graph_retriever_beats_baseline_on_a_relational_stratum_and_records_verdict', async () => {
    const pool = await getPool();
    await seedAndExtract(pool);

    const graphReport: EvalReport = await runGraphragBaseline(createGraphRetriever({ pool }));
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as EvalReport;

    const g = graphReport.configs['vector_live']!.by_stratum!;
    const b = baseline.configs['vector_live']!.by_stratum!;

    // The multi_hop win: entity-linking (beta inc → acme corp → berlin) ranks the gold
    // doc first, beating the baseline's mrr (gold retrieved but ranked lower).
    const relationalWin =
      g['multi_hop']!.mrr > b['multi_hop']!.mrr ||
      g['multi_hop']!.recall_at_k > b['multi_hop']!.recall_at_k ||
      g['global_sensemaking']!.recall_at_k > b['global_sensemaking']!.recall_at_k;

    // Record the per-stratum deltas + verdict (the gate evidence artifact).
    const lines = ['# GraphRAG Stage 2 gate — 2026-07-10', ''];
    for (const s of ['local_fact', 'global_sensemaking', 'multi_hop'] as const) {
      lines.push(
        `${s}: recall ${b[s]!.recall_at_k.toFixed(2)} -> ${g[s]!.recall_at_k.toFixed(2)}  |  ` +
          `mrr ${b[s]!.mrr.toFixed(2)} -> ${g[s]!.mrr.toFixed(2)}`,
      );
    }
    lines.push('', `VERDICT: ${relationalWin ? 'GO' : 'NO-GO'}`);
    writeFileSync(GATE_RECORD, `${lines.join('\n')}\n`, 'utf8');

    // Pin the SPECIFIC expected win (multi_hop mrr via entity-linking) in addition to
    // the general relationalWin — so a regression of the entity-linking advantage fails
    // loudly here, not just a silent fallback to some other stratum.
    expect(g['multi_hop']!.mrr).toBeGreaterThan(b['multi_hop']!.mrr);
    expect(relationalWin).toBe(true);
  });
});
