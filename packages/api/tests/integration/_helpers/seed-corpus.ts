/**
 * Helper that pre-seeds a deterministic corpus via lib's
 * `pipeline.ingest` — NOT raw INSERT (per plan T5.1 EC-9 accepted-risk
 * clarification: this is the LIB function, synchronous; NOT the worker
 * subprocess).
 *
 * EC-6 absorbed: each chunk text is IDENTICAL to the corresponding
 * query → stub embedder produces same vector → cosine similarity = 1.0
 * → score gate `> 0.7` passes guaranteed regardless of HNSW quirks.
 *
 * EC-8 absorbed: after seeding, asserts `chunks.length === N` against
 * raw SELECT; surfaces a different count BEFORE the retrievals test
 * asserts on it.
 */
import { createId } from '@paralleldrive/cuid2';
import type { Pool } from 'pg';

import { createTxtLoader } from 'looprag-core/loaders';
import { createRecursiveCharacterChunker, createTiktokenTokenizer } from 'looprag-core/chunkers';
import { createStubEmbedder } from 'looprag-core/embedders';
import { createStubLlmProvider } from 'looprag-core/llm-providers';
import { createAnswerPipeline } from 'looprag-core/pipeline';
import { createVectorRetriever } from 'looprag-core/retrievers';

export interface SeededCorpus {
  readonly collection_id: string;
  readonly doc_ids: readonly string[];
  readonly texts: readonly string[];
}

const SEED_TEXTS: readonly string[] = [
  'carbon emission ratio Q1 2025 report',
  'water usage benchmark for Q2 2025',
  'solar capacity expansion in Q3 2025',
  'wind turbine maintenance log Q4 2025',
  'biodiversity baseline survey 2025',
];

/**
 * Seed a fresh `collection` + 5 documents via `pipeline.ingest`.
 * Returns ids + the seeded texts so the test can query by exact match.
 *
 * `name` is parameterized (default `'seed-corpus'`) so a test can seed TWO
 * corpora in the same workspace without colliding on the unique
 * `(workspace_id, name)` constraint (e.g. the collection-scoping guard).
 */
export async function seedRetrievalCorpus(
  pool: Pool,
  opts: { name?: string } = {},
): Promise<SeededCorpus> {
  const collection_id = `col_${createId()}`;
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2)', [
    collection_id,
    opts.name ?? 'seed-corpus',
  ]);

  const embedder = createStubEmbedder({ dimensions: 1536 });
  const loader = createTxtLoader();
  const tokenizer = createTiktokenTokenizer();
  const chunker = createRecursiveCharacterChunker({ tokenizer });
  const retriever = createVectorRetriever({ pool, embedder });
  const llmProvider = createStubLlmProvider();

  const pipeline = createAnswerPipeline({
    pool,
    loader,
    chunker,
    embedder,
    retriever,
    llmProvider,
  });

  const doc_ids: string[] = [];
  // F-dom-dp-2 absorption: wrap the 5-doc loop so a mid-loop ingest failure
  // surfaces WITH the index that failed, instead of an opaque PipelineError
  // that leaves the corpus in a partial state without explaining which doc
  // broke. The integration test's `setupCleanDb({beforeEach})` TRUNCATEs
  // before the next test, so partial state itself is safe; the goal here
  // is DX — point at the failing seed text so a future debug session
  // doesn't burn hours.
  for (const [i, text] of SEED_TEXTS.entries()) {
    const doc_id = `doc_${createId()}`;
    try {
      // Pre-INSERT documents row per Q7 BREAKING (rc.12): lib stages no
      // longer INSERT documents — caller owns row creation.
      await pool.query(
        `INSERT INTO documents
          (id, collection_id, status, current_step, name, source_type, source_uri,
           size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
         VALUES ($1, $2, 'pending', 'ingest', $3, 'raw', $4, 0, NULL, 0, '{}', ARRAY[]::text[], $5, NULL)`,
        [doc_id, collection_id, `seed-${doc_id}.txt`, `inline://${doc_id}`, `sha-${doc_id}`],
      );
      await pipeline.ingest({
        source: Buffer.from(text, 'utf8'),
        doc_id,
        collection_id,
        sourceUri: `inline://${doc_id}`,
      });
      doc_ids.push(doc_id);
    } catch (err) {
      throw new Error(
        `seed-corpus partial failure at index ${i}/${SEED_TEXTS.length - 1} ` +
          `(doc_id=${doc_id}, text=${JSON.stringify(text.slice(0, 40))}...): ${
            err instanceof Error ? err.message : String(err)
          }`,
        { cause: err },
      );
    }
  }

  // EC-8 absorbed: pin chunks.length === 5 after seeding
  const chunkCount = await pool.query<{ count: string }>(
    'SELECT count(*) FROM chunks WHERE collection_id = $1',
    [collection_id],
  );
  const n = Number(chunkCount.rows[0]?.count ?? -1);
  if (n !== SEED_TEXTS.length) {
    throw new Error(
      `seed-corpus EC-8: expected ${SEED_TEXTS.length} chunks after seeding; got ${n}. ` +
        `Chunker may have split a seed text or pipeline failed silently. Aborting test setup.`,
    );
  }

  return { collection_id, doc_ids, texts: SEED_TEXTS };
}
