/**
 * M10 T1.2 (second half): ingestion of the golden set corpus.
 *
 * ── What this function replaces ─────────────────────────────────────────────────────
 * Before: the eval only ran on a machine where someone had already ingested the right documents,
 * and that condition was not recorded anywhere (#183). After: the corpus comes from the
 * versioned file and the harness itself puts it in the database: the `BeirEvaluator` pattern,
 * which builds the `Document`s from `corpus.items()` before retrieving anything.
 *
 * ── Idempotency by CONSTRUCTION, not by promise (EC-3) ──────────────────────────────
 * Every id is derived from the corpus id (`evalDocumentId`) and every INSERT uses
 * `ON CONFLICT DO NOTHING`. Running twice converges; it does not duplicate. If the id were generated
 * at ingest, the second run would duplicate the corpus and `recall@k` would go up: a wrong
 * number that looks right, which is the worst possible result for a harness.
 *
 * ── Isolation from the other lanes (EC-3) ───────────────────────────────────────────
 * Everything lives in a collection with a fixed id. Commit `db4adcd3` this week fixed integration
 * lanes that destroyed each other by sharing the same Postgres; the eval becomes a
 * third writer on the same tables, and without its own namespace either it tramples the lanes,
 * or they trample the baseline.
 */
import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import type { EvalCorpus } from '../src/domain/eval/dataset.js';

import { tenantScopedPool } from '../src/infrastructure/db/tenant-scoped-pool.js';
import { withWorkspaceScope } from '../src/infrastructure/db/workspace-scope.js';

import { evalDocumentId } from './dataset-loader.js';

/**
 * The collection of a golden set. **One per dataset**, not one for all.
 *
 * ── Why per dataset (a MEASURED defect, not a predicted one) ────────────────────────
 * The first version used a fixed id for every eval. When nfcorpus (3633 documents) ran
 * after the `v1` golden set (45), the 24 questions of `v1` started competing against 3633
 * irrelevant documents, and `recall@k` dropped from **0.146 to 0**.
 *
 * EC-3 of the plan isolated the eval from the other integration LANES; it did not foresee that datasets
 * would contaminate each other. The defect could only show up once a second dataset
 * existed, and it is the worst kind, because it produces a plausible number: `0` looks like "bad
 * retriever", not "polluted index".
 */
export function evalCollectionId(datasetId: string): string {
  return `col_eval_${datasetId}`;
}

/**
 * The WORKSPACE of the harness, for the same reason the collection has a fixed id.
 *
 * The header above already explains why the eval cannot share space with the
 * integration lanes: they trample each other. The bottom half was missing: the tables
 * have been scoped by `workspace_id` since migration 0027, and the harness did not
 * write the column. The rows fell into `DEFAULT 'default'`, which is everyone's
 * bucket; under a connection subject to the policy, `WITH CHECK` would refuse the
 * write and the harness simply would not run.
 *
 * One workspace per dataset, derived from the id, with the same discipline as
 * `evalCollectionId`: two datasets do not contaminate each other, and nothing of the eval touches
 * what a real tenant wrote.
 */
export function evalWorkspaceId(datasetId: string): string {
  return `ws_eval_${datasetId}`;
}

export interface IngestCorpusOptions {
  /** Identifies the golden set; goes into the document id. */
  readonly datasetId: string;
  /**
   * Produces the vectors of N texts. Injected: the domain does not choose an embedder (DIP).
   *
   * **In batches, not one at a time.** With 3,633 documents in nfcorpus, one call per document
   * would be 3,633 round-trips to the provider: minutes of network latency and a cost
   * dominated by request overhead, not by tokens. The embeddings API has a
   * batch version precisely for this.
   */
  readonly embedBatch: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;
  readonly provider?: string;
  readonly model?: string;
}

export interface IngestCorpusResult {
  readonly documents: number;
  readonly chunks: number;
  /** How many already existed: the observable proof that the second run did not duplicate. */
  readonly skipped: number;
}

/** A corpus document becomes ONE chunk: the corpus already comes in retrievable units. */
export async function ingestCorpus(
  pool: Pool,
  corpus: EvalCorpus,
  opts: IngestCorpusOptions,
): Promise<IngestCorpusResult> {
  const provider = opts.provider ?? 'stub';
  const model = opts.model ?? 'stub';
  const collectionId = evalCollectionId(opts.datasetId);
  const workspaceId = evalWorkspaceId(opts.datasetId);

  // The workspace row comes before everything: `collections.workspace_id` has an FK
  // to it. Written on the RAW pool on purpose: `workspaces` is the self table,
  // scoped by its own `id`, and creating it is precisely the act that has no
  // context to carry yet.
  await pool.query(
    `INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
    [workspaceId, `eval-${opts.datasetId}`],
  );

  // From here on, EVERY statement carries the context. Two things at once:
  // the writes pass the `WITH CHECK` of 0027, and the harness reads
  // see what it just wrote when the connection stops being a
  // superuser. Writing the column without applying the context would fix only the
  // half that writes.
  const scoped = tenantScopedPool(pool);
  return withWorkspaceScope(workspaceId, () =>
    ingestIntoWorkspace(scoped, corpus, opts, { collectionId, workspaceId, provider, model }),
  );
}

interface IngestScope {
  readonly collectionId: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly model: string;
}

async function ingestIntoWorkspace(
  pool: Pool,
  corpus: EvalCorpus,
  opts: IngestCorpusOptions,
  scope: IngestScope,
): Promise<IngestCorpusResult> {
  const { collectionId, workspaceId, provider, model } = scope;

  await pool.query(
    `INSERT INTO collections (id, workspace_id, name, description, is_default)
     VALUES ($1, $2, $3, $4, false) ON CONFLICT (id) DO NOTHING`,
    [collectionId, workspaceId, `eval-${opts.datasetId}`, `Corpus of golden set '${opts.datasetId}'`],
  );

  let documents = 0;
  let chunks = 0;
  let skipped = 0;

  // Batch size. 96 is conservative enough to fit the payload limit of
  // any provider and large enough for the request overhead to vanish.
  const BATCH = 96;
  const docs = Object.values(corpus);

  for (let i = 0; i < docs.length; i += BATCH) {
    const batch = docs.slice(i, i + BATCH);

    // Find out FIRST which of this batch are new, so as not to spend embedding on
    // a document already in the database: idempotency has to hold for cost too,
    // not only for the row count.
    const novos: { doc: (typeof docs)[number]; docId: string; chunkId: string }[] = [];
    for (const doc of batch) {
      const docId = evalDocumentId(opts.datasetId, doc.id);
      const chunkId = `chk_${createHash('sha256').update(docId).digest('hex').slice(0, 24)}`;
      const inserted = await pool.query(
        `INSERT INTO documents
           (id, workspace_id, collection_id, status, current_step, name, source_type, chunk_count, metadata)
         VALUES ($1, $2, $3, 'ready', 'done', $4, 'text', 1, $5)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [docId, workspaceId, collectionId, doc.title, JSON.stringify({ eval_corpus_id: doc.id })],
      );
      if (inserted.rowCount === 0) {
        skipped += 1;
        continue;
      }
      documents += 1;
      novos.push({ doc, docId, chunkId });
    }
    if (novos.length === 0) continue;

    const vetores = await opts.embedBatch(novos.map((n) => n.doc.text));

    for (let j = 0; j < novos.length; j++) {
      const { doc, docId, chunkId } = novos[j]!;
      const vector = vetores[j]!;
      await pool.query(
        `INSERT INTO chunks (id, workspace_id, document_id, collection_id, index, text, metadata)
         VALUES ($1, $2, $3, $4, 0, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [chunkId, workspaceId, docId, collectionId, doc.text, JSON.stringify({ title: doc.title, dataset: opts.datasetId })],
      );
      await pool.query(
        `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
         VALUES ($1, $2, $3, $4, $5, $6::vector) ON CONFLICT (id) DO NOTHING`,
        [
          `emb_${createHash('sha256').update(chunkId).digest('hex').slice(0, 24)}`,
          chunkId, provider, model, vector.length, `[${vector.join(',')}]`,
        ],
      );
      chunks += 1;
    }
  }

  return { documents, chunks, skipped };
}

/**
 * Removes the corpus of a golden set. It exists so the test can start over from zero without
 * truncating tables: truncating is exactly what broke the lanes in `db4adcd3`.
 */
export async function purgeEvalCorpus(pool: Pool, datasetId: string): Promise<void> {
  // The DELETE is scoped by the harness workspace, and not only by the id prefix.
  // Under the policy, a DELETE without context matches ZERO rows and COMMITS: the cleanup
  // "passes", the corpus stays, and the next ingestion measures on old data. That is the
  // same silence the scope column exists to eliminate, on the read side.
  const workspaceId = evalWorkspaceId(datasetId);
  await withWorkspaceScope(workspaceId, async () => {
    const scoped = tenantScopedPool(pool);
    await scoped.query(`DELETE FROM documents WHERE id LIKE $1`, [`eval:${datasetId}:%`]);
    // THE COLLECTION GOES TOO, and this is not over-caution. Leaving it behind makes the
    // `ON CONFLICT (id) DO NOTHING` of the next ingestion PRESERVE the old row,
    // and a test that asserts something about the collection then passes on the state of a
    // previous run. Measured: with the workspace column reverted on purpose,
    // the new test stayed green, because the right row was still there.
    await scoped.query(`DELETE FROM collections WHERE id = $1`, [evalCollectionId(datasetId)]);
  });
}
