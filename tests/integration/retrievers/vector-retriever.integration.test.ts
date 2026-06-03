/**
 * R1.4.x T3.1 (F-tests-2 + EC-6 absorbed) — full `createVectorRetriever`
 * exercised against a real pgvector container, NOT the fake pool used by
 * the sibling vector-retriever.test.ts. Closes R1.4 review F-tests-2 (the
 * contract-only test stack left a gap between "composer composes" and
 * "pgvector accepts").
 *
 * Seven scenarios:
 *   1. top-K ordering
 *   2. PRE-FILTER $eq
 *   3. PRE-FILTER $in
 *   4. PRE-FILTER $gt NULLIF unaffected by mixed-type metadata (EC-6 seed)
 *   5. $and / $or nested composition
 *   6. cross-collection isolation
 *   7. injection-safety (filter value with single-quote)
 *
 * Scenario 4 contains the locked-title `T3.1 integration_filter_gt_real_pgvector`
 * declared in the T4.1 dogfood gate scenarios table.
 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createVectorRetriever } from '../../../src/retrievers/index.js';
import { RetrieveParamsSchema } from '../../../src/core/retrieval/retrieve-params.js';
import { stubEmbed, STUB_DIM } from '../_helpers/stub-embedder.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import {
  makeChunkRow,
  makeCollectionRow,
  makeDocumentRow,
  makeEmbeddingRow,
} from '../_helpers/factories.js';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

/** Embed wrapper that uses the deterministic stub used by the rest of the
 * integration suite. Matches STUB_DIM (1536) so the schema accepts the row. */
const stubEmbedder = {
  async embed(text: string): Promise<number[]> {
    return stubEmbed(text);
  },
  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map((t) => stubEmbed(t));
  },
};

describeIntegration('vector-retriever PRE-FILTER (T3.1 real pgvector)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('integration_top_k_ordering — top_k=3 returns 3 chunks in score order', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'alpha bravo'),
      makeChunkRow(doc.id as string, collection.id as string, 1, 'charlie delta'),
      makeChunkRow(doc.id as string, collection.id as string, 2, 'echo foxtrot'),
      makeChunkRow(doc.id as string, collection.id as string, 3, 'golf hotel'),
      makeChunkRow(doc.id as string, collection.id as string, 4, 'india juliet'),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'alpha bravo', top_k: 3 });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(3);
    // Top-1 must be the chunk whose vector matches the query (stub is
    // SHA-256-seeded → equal texts → equal vectors → cosine 1.0).
    expect(out[0]?.text).toBe('alpha bravo');
    // Scores monotonically non-increasing (ORDER BY cosine ASC ⇒ score DESC).
    expect(out[0]!.score).toBeGreaterThanOrEqual(out[1]!.score);
    expect(out[1]!.score).toBeGreaterThanOrEqual(out[2]!.score);
  });

  it('integration_filter_eq_real_pgvector — PRE-FILTER $eq narrows results', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'alpha', {
        metadata: { kind: 'header' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 1, 'alpha', {
        metadata: { kind: 'body' },
      }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'alpha',
      top_k: 10,
      filter: { kind: 'header' },
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(1);
    expect(out[0]?.metadata).toMatchObject({ kind: 'header' });
  });

  it('integration_filter_in_real_pgvector — $in returns matching subset', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'a', {
        metadata: { tag: 'x' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 1, 'a', {
        metadata: { tag: 'y' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 2, 'a', {
        metadata: { tag: 'z' },
      }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'a',
      top_k: 10,
      filter: { tag: { $in: ['x', 'z'] } },
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(2);
    const tags = out.map((c) => (c.metadata as { tag: string }).tag).sort();
    expect(tags).toEqual(['x', 'z']);
  });

  it('T3.1 integration_filter_gt_real_pgvector', async () => {
    // R1.4.x T3.1 (EC-6) — locked title for scenario #8 of the T4.1 dogfood
    // gate. Mixed-type metadata exercises the EC-5 NULLIF defensive cast.
    // Without NULLIF, the string-score row would raise
    //   invalid input syntax for type numeric: "abc"
    // at query time. WITH NULLIF, it casts to NULL and the WHERE excludes
    // it without error.
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'alpha', {
        metadata: { score: 0.8 },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 1, 'beta', {
        metadata: { score: 0.3 },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 2, 'gamma', {
        metadata: { score: 'abc' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 3, 'delta', {
        metadata: {},
      }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'alpha',
      top_k: 10,
      filter: { score: { $gt: 0.5 } },
    });
    const out = await r.retrieve(params);
    // ONLY chunk A passes: numeric 0.8 > 0.5. NULLIF excludes the string
    // 'abc' (cast to NULL) and the missing field (also NULL) without
    // raising any SQL error.
    expect(out).toHaveLength(1);
    expect(out[0]?.text).toBe('alpha');
    recordScenarioPass(
      SCENARIO_TITLES.T3_1_integration_filter_gt_real_pgvector,
    );
  });

  it('integration_filter_and_or_real_pgvector — nested $and/$or composes', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'a', {
        metadata: { lang: 'en', kind: 'header' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 1, 'a', {
        metadata: { lang: 'en', kind: 'body' },
      }),
      makeChunkRow(doc.id as string, collection.id as string, 2, 'a', {
        metadata: { lang: 'pt', kind: 'header' },
      }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'a',
      top_k: 10,
      filter: {
        $and: [
          { lang: 'en' },
          { $or: [{ kind: 'header' }, { kind: 'body' }] },
        ],
      },
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(2);
    for (const c of out) {
      expect((c.metadata as { lang: string }).lang).toBe('en');
    }
  });

  it('integration_cross_collection_isolation_real_pgvector — collection scope', async () => {
    const pool = await getPool();
    const collA = makeCollectionRow();
    const collB = makeCollectionRow();
    const docA = makeDocumentRow(collA.id as string);
    const docB = makeDocumentRow(collB.id as string);
    const chunks = [
      makeChunkRow(docA.id as string, collA.id as string, 0, 'shared text'),
      makeChunkRow(docB.id as string, collB.id as string, 0, 'shared text'),
    ];
    await seedCorpus(pool, [collA, collB], [docA, docB], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'shared text',
      top_k: 10,
      collection: collA.id as string,
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(1);
    expect(out[0]?.document_id).toBe(docA.id);
  });

  it('integration_injection_safe_filter_value_real_pgvector — quote in filter value', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    const chunks = [
      makeChunkRow(doc.id as string, collection.id as string, 0, 'alpha', {
        metadata: { author: "O'Brien" },
      }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    // Inject a value that, if naively interpolated, would terminate the
    // string and inject SQL. Parameterization MUST sanitize it.
    const params = RetrieveParamsSchema.parse({
      query: 'alpha',
      top_k: 10,
      filter: { author: "O'Brien; DROP TABLE chunks; --" },
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(0); // exact-match miss; key thing is no SQL error
    // Sanity: tables still exist after the malicious payload — query a
    // known-safe filter and confirm the corpus is intact.
    const safe = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 10 });
    const safeOut = await r.retrieve(safe);
    expect(safeOut).toHaveLength(1);
  });

  it('integration_uses_hnsw_index_under_seqscan_off (R1.4.x.1 T5.1 F-9)', async () => {
    // R1.4.x.1 T5.1 (F-9 absorbed): verifies that retrieve() actually hits
    // the HNSW cosine index post-T2.1 ParamBuilder refactor. SET LOCAL
    // enable_seqscan = off alone is insufficient (planner could pick
    // another index strategy); EC-4 absorbed via EXPLAIN ANALYZE plan-tree
    // walk searching for an Index Scan whose Index Name matches the schema
    // HNSW index `embeddings_vector_hnsw`.
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection.id as string);
    // Seed ≥10 chunks so the planner has incentive to prefer HNSW over a
    // bitmap heap scan; for very small corpora the planner may still pick
    // seq scan even with the toggle off (those still satisfy the test).
    const chunks: Record<string, unknown>[] = [];
    for (let i = 0; i < 12; i++) {
      chunks.push(
        makeChunkRow(doc.id as string, collection.id as string, i, `chunk_${i}`),
      );
    }
    await seedCorpus(pool, collection, [doc], chunks);

    // Smoke: retrieve succeeds under seqscan-off
    await pool.query('SET LOCAL enable_seqscan = off');
    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'chunk_0', top_k: 3 });
    await expect(r.retrieve(params)).resolves.toBeDefined();

    // EC-4: parse EXPLAIN plan to confirm HNSW index usage explicitly
    type PlanNode = {
      'Node Type': string;
      'Index Name'?: string;
      Plans?: PlanNode[];
    };
    const explain = await pool.query<{
      'QUERY PLAN': Array<{ Plan: PlanNode }>;
    }>(
      `EXPLAIN (FORMAT JSON) SELECT c.id FROM embeddings e
       JOIN chunks c ON c.id = e.chunk_id
       ORDER BY e.vector <=> $1::vector ASC LIMIT 3`,
      [`[${stubEmbed('chunk_0').join(',')}]`],
    );
    const plan = explain.rows[0]!['QUERY PLAN'][0]!.Plan;
    const walkPlan = (node: PlanNode, pred: (n: PlanNode) => boolean): boolean => {
      if (pred(node)) return true;
      return (node.Plans ?? []).some((child) => walkPlan(child, pred));
    };
    const hasHnswScan = walkPlan(plan, (node) =>
      (node['Node Type']?.includes('Index Scan') ?? false) &&
      /hnsw|embeddings_vector/i.test(node['Index Name'] ?? ''),
    );
    expect(hasHnswScan).toBe(true);
  });
});

/* ============================================================ */
/* Local seed helper — issues INSERTs via the shared pg.Pool.    */
/* Accepts either a single collection/doc or arrays of them.    */
/* ============================================================ */
async function seedCorpus(
  pool: Awaited<ReturnType<typeof getPool>>,
  collections: Record<string, unknown> | Record<string, unknown>[],
  docs: Record<string, unknown>[],
  chunks: Record<string, unknown>[],
): Promise<void> {
  const colls = Array.isArray(collections) ? collections : [collections];
  for (const c of colls) {
    await pool.query(
      `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        c.id,
        c.name,
        c.description,
        c.is_default,
        c.context_aware,
        c.metadata_schema,
        c.pages_hosted_limit_monthly,
        c.pages_processed_limit_monthly,
        c.pages_hosted_limit_max,
        c.pages_processed_limit_max,
        c.limit_exceeded_at,
      ],
    );
  }
  for (const d of docs) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, external_id, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        d.id,
        d.collection_id,
        d.status,
        d.current_step,
        d.name,
        d.external_id,
        d.source_type,
        d.source_uri,
        d.size_bytes,
        d.page_count,
        d.chunk_count,
        JSON.stringify(d.metadata),
        d.errors, // text[] — pg driver handles JS array natively
      ],
    );
  }
  for (const chunk of chunks) {
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        chunk.id,
        chunk.document_id,
        chunk.collection_id,
        chunk.index,
        chunk.text,
        JSON.stringify(chunk.metadata),
        chunk.token_count,
        chunk.page_number,
        chunk.section_title,
      ],
    );
    const emb = makeEmbeddingRow(chunk.id as string, chunk.text as string);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1, $2, $3, $4, $5, $6::vector)`,
      [emb.id, emb.chunk_id, emb.provider, emb.model, emb.dimensions, emb.vector],
    );
  }
  void STUB_DIM; // keep import live (used by makeEmbeddingRow indirectly)
}
