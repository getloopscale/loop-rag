/**
 * eval-harness-live-wiring T3.1 — proves the eval Evaluator wired to the REAL
 * `createVectorRetriever` against a real pgvector container produces a
 * well-formed report, and the baseline read/write/diff round-trips. Uses the
 * deterministic stub embedder (SHA-256 seeded — equal text ⇒ equal vector ⇒
 * cosine 1.0) so the planted-gold assertion is robust (EC-4), like the rest of
 * the integration suite. Gold labels are `document_id`s (EC-1).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { stubEmbed } from '../_helpers/stub-embedder.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow, makeDocumentRow, makeEmbeddingRow } from '../_helpers/factories.js';
import { createVectorRetriever } from '../../../src/domain/retrievers/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { compareToBaseline } from '../../../src/domain/eval/index.js';
import {
  DEFAULT_THRESHOLDS,
  readBaseline,
  runLiveEvaluation,
  writeBaseline,
} from '../../../eval/run-live.js';

const stubEmbedder = {
  // `provider` and `model` are READONLY members of the `Embedder` interface and map 1-to-1
  // to the `embeddings.provider` / `embeddings.model` columns. This double omitted them: real
  // drift between test and contract, invisible because `tests/**` was outside the typecheck
  // (#139). `'stub'` is the value the production stub embedder itself declares.
  provider: 'stub' as const,
  model: 'stub',
  embed: (text: string): Promise<number[]> => Promise.resolve(stubEmbed(text)),
  embedBatch: (texts: string[]): Promise<number[][]> => Promise.resolve(texts.map((t) => stubEmbed(t))),
};

/** Seed one collection + one document (with a single chunk + its stub embedding). */
async function seedDoc(
  pool: Awaited<ReturnType<typeof getPool>>,
  collection: Record<string, unknown>,
  doc: Record<string, unknown>,
  chunkText: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection['id'], collection['name'], collection['description'], collection['is_default'], collection['context_aware'], collection['metadata_schema'], collection['pages_hosted_limit_monthly'], collection['pages_processed_limit_monthly'], collection['pages_hosted_limit_max'], collection['pages_processed_limit_max'], collection['limit_exceeded_at']],
  );
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, external_id, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [doc['id'], doc['collection_id'], doc['status'], doc['current_step'], doc['name'], doc['external_id'], doc['source_type'], doc['source_uri'], doc['size_bytes'], doc['page_count'], doc['chunk_count'], JSON.stringify(doc['metadata']), doc['errors']],
  );
  const chunk = makeChunkRow(doc['id'] as string, collection['id'] as string, 0, chunkText);
  await pool.query(
    `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [chunk['id'], chunk['document_id'], chunk['collection_id'], chunk['index'], chunk['text'], JSON.stringify(chunk['metadata']), chunk['token_count'], chunk['page_number'], chunk['section_title']],
  );
  const emb = makeEmbeddingRow(chunk['id'] as string, chunk['text'] as string);
  await pool.query(
    `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,$3,$4,$5,$6::vector)`,
    [emb['id'], emb['chunk_id'], emb['provider'], emb['model'], emb['dimensions'], emb['vector']],
  );
}

describeIntegration('eval-harness live wiring (T3.1 real pgvector)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_live_config_wiring_produces_wellformed_report', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const goldDoc = makeDocumentRow(collection['id'] as string);
    const otherDoc = makeDocumentRow(collection['id'] as string);
    await seedDoc(pool, collection, goldDoc, 'the capital of france is paris');
    await seedDoc(pool, collection, otherDoc, 'photosynthesis converts light into chemical energy');

    const retriever = createVectorRetriever({ pool, embedder: stubEmbedder });
    const dataset: EvalDataset = {
      k: 3,
      cases: [{ id: 'c1', question: 'the capital of france is paris', gold_chunk_ids: [goldDoc['id'] as string] }],
    };

    const report = await runLiveEvaluation(retriever, dataset);
    const r = report.configs['vector_live']!;

    expect(r.evaluated).toBeGreaterThanOrEqual(1);
    expect(r.errored).toBe(0);
    // EC-4: stub embedder → query == gold chunk text → cosine 1.0 → gold retrieved.
    expect(r.recall_at_k).toBeGreaterThan(0);
    for (const m of [r.recall_at_k, r.precision_at_k, r.hit_rate_at_k, r.ndcg_at_k] as const) {
      expect(m).toBeGreaterThanOrEqual(0);
      expect(m).toBeLessThanOrEqual(1);
    }
    expect(r.faithfulness).toBeNull(); // no answer fn in the live config
  });

  it('test_baseline_roundtrip_and_no_selfregression', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const goldDoc = makeDocumentRow(collection['id'] as string);
    await seedDoc(pool, collection, goldDoc, 'the mitochondria is the powerhouse of the cell');
    const retriever = createVectorRetriever({ pool, embedder: stubEmbedder });
    const dataset: EvalDataset = {
      k: 3,
      cases: [{ id: 'c1', question: 'the mitochondria is the powerhouse of the cell', gold_chunk_ids: [goldDoc['id'] as string] }],
    };
    const report = await runLiveEvaluation(retriever, dataset);

    const dir = mkdtempSync(join(tmpdir(), 'eval-baseline-'));
    const path = join(dir, 'eval-baseline.json');
    try {
      // Absent baseline → null (first run).
      expect(readBaseline(path)).toBeNull();
      // Write then read round-trips to the same report.
      writeBaseline(path, report);
      expect(readBaseline(path)).toEqual(report);
      // A report never regresses against itself.
      expect(compareToBaseline(report, report, DEFAULT_THRESHOLDS)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
