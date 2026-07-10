/**
 * ROADMAP.md M19 T3.2 — records the per-stratum hybrid+rerank baseline the M20 graph
 * retriever must beat (blueprint ADR D3). Real Postgres (gated on LOOPKNOWLEDGE_PG_URI);
 * deterministic stub embedder → the committed baseline is reproducible without OpenAI.
 *
 * To (re)generate the committed baseline: run with WRITE_BASELINE=1.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { createHybridRetriever } from 'looprag/retrievers';

import type { EvalReport } from '../../../src/domain/eval/index.js';
import {
  BASELINE_PATH,
  loadStage1Dataset,
  runGraphragBaseline,
  writeBaseline,
} from '../../../eval/run-graphrag-baseline.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow, makeEmbeddingRow } from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const STRATA = ['local_fact', 'global_sensemaking', 'multi_hop'] as const;

// Fixed gold document ids matching the committed dataset's gold labels, PLUS keyword-
// competing distractors (review HIGH-1): without distractors the tiny corpus saturates
// recall@3 to 1.0, leaving M20 no headroom. The distractors share vocabulary with the
// relational-stratum questions so the baseline is NOT trivially perfect — the gate that
// M20 must beat has real room on the global_sensemaking / multi_hop strata.
const CORPUS: readonly { id: string; text: string }[] = [
  // Gold documents (referenced by the dataset).
  { id: 'doc-lf-1', text: 'the capital of atlantis is poseidonia' },
  { id: 'doc-lf-2', text: 'the mitochondria is the powerhouse of the cell' },
  { id: 'doc-gs-1', text: 'marine research notes: tides, currents, and coastal erosion recur throughout' },
  { id: 'doc-gs-2', text: 'the energy program shifts toward renewable solar and wind capacity' },
  { id: 'doc-mh-1', text: 'acme corp acquired beta inc; acme corp operates from berlin' },
  { id: 'doc-mh-2', text: 'the cell biology lab led by dr rivera published the powerhouse finding' },
  // Distractors — compete on keywords with the relational questions, never gold.
  { id: 'dis-1', text: 'the marine research themes include salinity and plankton and recurring migration' },
  { id: 'dis-2', text: 'the energy program overall direction favours grid storage and demand response' },
  { id: 'dis-3', text: 'gamma corp acquired omega inc and gamma corp operates from munich' },
  { id: 'dis-4', text: 'delta corp acquired sigma inc; the company operated from hamburg for years' },
  { id: 'dis-5', text: 'a biology lab led by dr santos published a mitochondria energy finding' },
  { id: 'dis-6', text: 'the physics lab that published the powerhouse result was led by dr chen' },
  { id: 'dis-7', text: 'coastal research notes on erosion currents and tides recur across the survey' },
  { id: 'dis-8', text: 'the renewable energy program summary highlights solar wind and capacity growth' },
];

const stubEmbedder = {
  async embed(t: string): Promise<number[]> {
    return stubEmbed(t);
  },
  async embedBatch(ts: string[]): Promise<number[][]> {
    return ts.map((t) => stubEmbed(t));
  },
};

async function seedCorpus(pool: Pool): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [
      collection.id,
      collection.name,
      collection.description,
      collection.is_default,
      collection.context_aware,
      collection.metadata_schema,
      collection.pages_hosted_limit_monthly,
      collection.pages_processed_limit_monthly,
      collection.pages_hosted_limit_max,
      collection.pages_processed_limit_max,
      collection.limit_exceeded_at,
    ],
  );
  for (const doc of CORPUS) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors) VALUES ($1,$2,'ready','done',$3,'raw','inline://x',0,NULL,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
      [doc.id, collectionId, `${doc.id}.txt`],
    );
    const chunk = makeChunkRow(doc.id, collectionId, 0, doc.text);
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [chunk.id, chunk.document_id, chunk.collection_id, chunk.index, chunk.text, JSON.stringify(chunk.metadata), chunk.token_count, chunk.page_number, chunk.section_title],
    );
    const emb = makeEmbeddingRow(chunk.id as string, doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,$3,$4,$5,$6::vector)`,
      [emb.id, emb.chunk_id, emb.provider, emb.model, emb.dimensions, emb.vector],
    );
  }
}

describeIntegration('graphrag stage-1 baseline (M19 T3.2)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('baseline_dataset_has_all_three_strata', () => {
    const dataset = loadStage1Dataset();
    const present = new Set(dataset.cases.map((c) => c.stratum));
    for (const s of STRATA) expect(present.has(s)).toBe(true);
  });

  it('records_per_stratum_baseline_for_hybrid_retriever', async () => {
    const pool = await getPool();
    await seedCorpus(pool);
    const retriever = createHybridRetriever({ pool, embedder: stubEmbedder });

    const report: EvalReport = await runGraphragBaseline(retriever);
    const cfg = report.configs['vector_live']!;
    expect(cfg.by_stratum).toBeDefined();
    for (const s of STRATA) {
      const block = cfg.by_stratum![s];
      expect(block, `stratum ${s} present`).toBeDefined();
      expect(block!.recall_at_k).toBeGreaterThanOrEqual(0);
      expect(block!.recall_at_k).toBeLessThanOrEqual(1);
      expect(block!.evaluated).toBeGreaterThanOrEqual(1);
    }

    // Persist: to the committed baseline under WRITE_BASELINE=1, else a temp roundtrip.
    if (process.env['WRITE_BASELINE'] === '1') {
      writeBaseline(BASELINE_PATH, report);
      expect(existsSync(BASELINE_PATH)).toBe(true);
    } else {
      const dir = mkdtempSync(join(tmpdir(), 'graphrag-baseline-'));
      try {
        const path = join(dir, 'b.json');
        writeBaseline(path, report);
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as EvalReport;
        expect(Object.keys(parsed.configs['vector_live']!.by_stratum!).sort()).toEqual(
          [...STRATA].sort(),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
