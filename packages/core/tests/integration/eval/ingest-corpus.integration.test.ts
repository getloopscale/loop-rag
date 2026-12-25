/**
 * M10 T1.2: integration test of corpus ingestion, against REAL pgvector.
 *
 * This is the test that proves the central claim of the milestone: **the harness ingests its
 * own corpus**, so the eval runs on a machine without a pre-populated database. Without it,
 * "self-contained" would be design, not code.
 *
 * The case that matters most is `test_ingestion_is_idempotent`: it proves idempotency by
 * OBSERVATION, not by reading the code. If it fails, the corpus duplicates and `recall@k`
 * goes up: a wrong number that looks right.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { stubEmbed } from '../../../src/domain/embedders/index.js';
import { loadGoldenSet } from '../../../eval/dataset-loader.js';
import {
  evalCollectionId,
  evalWorkspaceId,
  ingestCorpus,
  purgeEvalCorpus,
} from '../../../eval/ingest-corpus.js';
import { getPool } from '../_helpers/db.js';

const DATASET = 'itest';
const GOLDEN_DIR = new URL('../../../eval/fixtures/v1', import.meta.url).pathname;

describe('golden set corpus ingestion (M10 T1.2)', () => {
  beforeAll(async () => {
    await purgeEvalCorpus(await getPool(), DATASET);
  });

  afterAll(async () => {
    // Cleans up what this test created, without TRUNCATE: truncating is what broke the lanes in
    // `db4adcd3`, and the eval is a third writer on the same tables.
    await purgeEvalCorpus(await getPool(), DATASET);
  });

  it('test_ingests_the_versioned_corpus_and_gold_resolves_in_the_database', async () => {
    const pool = await getPool();
    const set = loadGoldenSet(GOLDEN_DIR);

    const r = await ingestCorpus(pool, set.corpus, { datasetId: DATASET, embedBatch: (t) => Promise.resolve(t.map(stubEmbed)) });

    expect(r.documents).toBe(Object.keys(set.corpus).length);
    expect(r.chunks).toBe(r.documents);

    // The property that makes the benchmark reproducible: every gold ID of the qrels has a
    // matching document IN THE DATABASE, derived from the file, not from a previous state.
    const goldIds = new Set(Object.values(set.qrels).flatMap((j) => Object.keys(j)));
    for (const goldId of goldIds) {
      const { rowCount } = await pool.query(
        `SELECT 1 FROM documents WHERE id = $1 AND collection_id = $2`,
        [`eval:${DATASET}:${goldId}`, evalCollectionId(DATASET)],
      );
      expect(rowCount, `gold '${goldId}' did not resolve in the database`).toBe(1);
    }
  });

  it('test_ingestion_is_idempotent', async () => {
    const pool = await getPool();
    const set = loadGoldenSet(GOLDEN_DIR);

    const before = await pool.query(`SELECT count(*)::int AS n FROM documents WHERE id LIKE $1`, [
      `eval:${DATASET}:%`,
    ]);

    // Second run over the same corpus.
    const r = await ingestCorpus(pool, set.corpus, { datasetId: DATASET, embedBatch: (t) => Promise.resolve(t.map(stubEmbed)) });

    const after = await pool.query(`SELECT count(*)::int AS n FROM documents WHERE id LIKE $1`, [
      `eval:${DATASET}:%`,
    ]);

    // OBSERVED idempotency: nothing new got in, and the function honestly reports that it skipped.
    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect(r.documents).toBe(0);
    expect(r.skipped).toBe(Object.keys(set.corpus).length);
  });

  it('test_corpus_stays_isolated_in_the_eval_own_collection', async () => {
    const pool = await getPool();

    const { rows } = await pool.query(
      `SELECT DISTINCT collection_id FROM documents WHERE id LIKE $1`,
      [`eval:${DATASET}:%`],
    );

    // Without its own namespace, either the eval runs over the other lanes or they run over the baseline.
    expect(rows).toHaveLength(1);
    expect(rows[0].collection_id).toBe(evalCollectionId(DATASET));
  });

  it('test_corpus_is_born_in_the_eval_workspace_and_not_in_the_default_bucket', async () => {
    // THE DEFECT THIS PREVENTS (#219): the three tables are scoped by
    // `workspace_id` since 0027, and the harness did not write the column. The rows
    // fell into `default` (the shared bucket), mixed with whatever else
    // was there. Under a connection subject to the policy, the `WITH CHECK` would reject the
    // write and the harness would not even run.
    //
    // The suite runs as superuser, which ignores RLS, so none of this would show up
    // on its own: the test asserts the COLUMN, which is observable under both roles.
    const pool = await getPool();
    const set = loadGoldenSet(GOLDEN_DIR);
    await ingestCorpus(pool, set.corpus, {
      datasetId: DATASET,
      embedBatch: (t) => Promise.resolve(t.map(stubEmbed)),
    });

    const ws = evalWorkspaceId(DATASET);
    for (const table of ['collections', 'documents', 'chunks'] as const) {
      const target =
        table === 'collections'
          ? { sql: `SELECT workspace_id FROM collections WHERE id = $1`, args: [evalCollectionId(DATASET)] }
          : { sql: `SELECT DISTINCT workspace_id FROM ${table} WHERE collection_id = $1`, args: [evalCollectionId(DATASET)] };
      const { rows } = await pool.query<{ workspace_id: string }>(target.sql, target.args);

      expect(rows.length, `${table}: the harness wrote nothing`).toBeGreaterThan(0);
      expect(
        rows.map((r) => r.workspace_id),
        `${table}: some row was born outside the eval workspace`,
      ).toEqual(rows.map(() => ws));
    }
  });
});
