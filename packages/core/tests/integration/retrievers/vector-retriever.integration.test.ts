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

import { createVectorRetriever } from '../../../src/domain/retrievers/index.js';
import { RetrieveParamsSchema } from 'looprag-contract/retrieval';
import { stubEmbed, STUB_DIM } from '../_helpers/stub-embedder.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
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
  // `provider` and `model` are READONLY members of the `Embedder` interface and map 1-to-1
  // to the `embeddings.provider` / `embeddings.model` columns. This double omitted them: real
  // drift between test and contract, invisible because `tests/**` was outside the typecheck
  // (#139). `'stub'` is the value the production stub embedder itself declares.
  provider: 'stub' as const,
  model: 'stub',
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
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha bravo'),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'charlie delta'),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'echo foxtrot'),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 3, 'golf hotel'),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 4, 'india juliet'),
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
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', {
        metadata: { kind: 'header' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'alpha', {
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
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'a', {
        metadata: { tag: 'x' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'a', {
        metadata: { tag: 'y' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'a', {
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
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', {
        metadata: { score: 0.8 },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'beta', {
        metadata: { score: 0.3 },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'gamma', {
        metadata: { score: 'abc' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 3, 'delta', {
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
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'a', {
        metadata: { lang: 'en', kind: 'header' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'a', {
        metadata: { lang: 'en', kind: 'body' },
      }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'a', {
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

  // The HNSW index returns the nearest rows of the whole table and the scope is applied
  // after. A small collection beside a large one then gets fewer rows than it holds, or
  // none. `enable_sort = off` makes the planner take that index plan here, as it would on
  // its own with other statistics.
  it('a small collection keeps its nearest chunks beside a large one', { timeout: 120_000 }, async () => {
    const pool = await getPool();
    await ensureHnswIndex(pool);
    const large = makeCollectionRow();
    const small = makeCollectionRow();
    const largeDoc = makeDocumentRow(large['id'] as string);
    const smallDoc = makeDocumentRow(small['id'] as string);
    const largeChunks = Array.from({ length: 1500 }, (_, i) =>
      makeChunkRow(largeDoc['id'] as string, large['id'] as string, i, `large corpus passage ${i}`),
    );
    const smallChunks = Array.from({ length: 8 }, (_, i) =>
      makeChunkRow(smallDoc['id'] as string, small['id'] as string, i, `small corpus passage ${i}`),
    );
    await seedCorpus(pool, [large, small], [largeDoc, smallDoc], [...largeChunks, ...smallChunks]);
    await pool.query('ANALYZE chunks');
    await pool.query('ANALYZE embeddings');

    const client = await pool.connect();
    try {
      await client.query('SET enable_sort = off');
      const r = createVectorRetriever({
        pool: client as unknown as Awaited<ReturnType<typeof getPool>>,
        embedder: stubEmbedder,
      });
      const params = RetrieveParamsSchema.parse({
        query: 'a question about anything',
        top_k: 8,
        collection: small['id'],
      });

      const out = await r.retrieve(params);

      expect(out).toHaveLength(8);
      expect(new Set(out.map((c) => c.document_id))).toEqual(new Set([smallDoc['id']]));
    } finally {
      await client.query('RESET enable_sort');
      client.release();
    }
  });

  it('integration_cross_collection_isolation_real_pgvector — collection scope', async () => {
    const pool = await getPool();
    const collA = makeCollectionRow();
    const collB = makeCollectionRow();
    const docA = makeDocumentRow(collA['id'] as string);
    const docB = makeDocumentRow(collB['id'] as string);
    const chunks = [
      makeChunkRow(docA['id'] as string, collA['id'] as string, 0, 'shared text'),
      makeChunkRow(docB['id'] as string, collB['id'] as string, 0, 'shared text'),
    ];
    await seedCorpus(pool, [collA, collB], [docA, docB], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({
      query: 'shared text',
      top_k: 10,
      collection: collA['id'] as string,
    });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(1);
    expect(out[0]?.document_id).toBe(docA['id']);
  });

  it('integration_injection_safe_filter_value_real_pgvector — quote in filter value', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', {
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

  // #167: its OWN ceiling, above the lane's 30 s default.
  //
  // This is the only test in the file that seeds 1000 rows; the others use a handful. The
  // 30 s default is a generic budget it never fit in: measured at 28.9 s BEFORE the
  // index order fix (97% of the ceiling) and ~16 s after. So little margin was left
  // that the machine load decided the outcome: with a high `load average` I measured 31 s;
  // with a quiet machine, 15 s. A test whose verdict depends on who else is running does not
  // test the code.
  //
  // This is NOT loosening the assertion: it stays identical, and the `expect` is only reached
  // after the same work as always. It is fixing a wrong budget. The ceiling is still
  // finite: a real hang (stuck lock, index that does not build) keeps failing,
  // only because it hangs, not because of CPU contention.
  it('integration_uses_hnsw_index_under_seqscan_off (R1.4.x.2 F-1+F-3+F-8)', { timeout: 120_000 }, async () => {
    // R1.4.x.2 absorptions (T2.1 — drift-recovered):
    //
    //   F-1: pgvector docs LITERAL pattern — "BEGIN; SET LOCAL enable_seqscan = off;
    //        SELECT ... COMMIT;". SET LOCAL is transaction-scoped; outside a
    //        transaction it emits a warning and has no effect (per PostgreSQL
    //        docs, blueprint Q7). Borrowed dedicated client guarantees the
    //        SET LOCAL and the EXPLAIN run on the SAME backend connection.
    //
    //   F-3: ≥ 1000 chunks via `seedThousandChunks`. ADR D3 said "no ANALYZE",
    //        citing the pgvector docs; that holds for HNSW itself, and #167 showed
    //        that the JOIN order is another matter. Today there is an `ANALYZE` of the three
    //        tables before the EXPLAIN, justified at the point of use.
    //
    //   F-8: `ensureHnswIndex(pool)` runs before seeding so fresh test envs
    //        produced by `npm run db:push` still observe the HNSW index.
    //
    //   F-2: deliberately NOT proven via this test — see drift event D-001
    //        at `.claude/knowledge-base/implementations/r1-4-x-2-hnsw-test-
    //        hardening-drift.jsonl`. Production SQL emits an `ORDER BY
    //        e.vector <=> $1 ASC, c.id ASC` tie-breaker (R0.1 EC-10) which
    //        forces the planner to a Sort node and DISQUALIFIES the HNSW
    //        index (HNSW can only deliver order-by-vector-distance, not a
    //        multi-key sort). Using `buildRetrieveSql()` verbatim here would
    //        make the HNSW assertion impossible to satisfy. F-2 root cause
    //        (production↔test SQL drift) is CLOSED STRUCTURALLY by the
    //        sibling unit test
    //        `buildRetrieveSql_output_matches_vector_retriever_emitted_sql`
    //        in `src/retrievers/__tests__/build-retrieve-sql.test.ts`,
    //        which spies on pool.query in a fake-pool retrieve() invocation
    //        and asserts the captured SQL === buildRetrieveSql(samePlace-
    //        holders) byte-for-byte. THIS integration scenario instead
    //        proves the HNSW index is REACHABLE under hostile planner
    //        config via a no-tie-breaker SQL whose shape mirrors the
    //        production SELECT/JOIN structure.
    //
    // EC-2 absorbed: defensive ANALYZE-and-retry-once if hasHnswScan is
    // still false after the first EXPLAIN. Cheap insurance against planner
    // stats edge cases (e.g., HNSW index created on empty table, 1000 rows
    // appended after — pgvector docs say ANALYZE is not required for HNSW
    // but the planner may still pick seq scan with stale stats).
    //
    // EC-5 absorbed: nested try/catch executes a best-effort ROLLBACK if
    // anything inside the transaction throws BEFORE the planned COMMIT.
    // Without this, an EXPLAIN error would leak the implicit transaction
    // state to the pool and the `finally release()` would return a
    // poisoned client to the pool.
    //
    // EC-6 absorbed: COMMIT (not ROLLBACK) — pgvector docs LITERAL pattern
    // (blueprint Q8) uses COMMIT. EXPLAIN + ANALYZE are zero-row-change
    // operations; COMMIT is benign and matches the authoritative source
    // verbatim per Unbreakable Rule 3.
    //
    // EC-7 documented: if Postgres 17+ ever picks bitmap heap scan despite
    // SET LOCAL enable_seqscan = off, the next remediation step is to ALSO
    // SET LOCAL enable_bitmapscan = off + enable_indexonlyscan = on. Not
    // applied today because pgvector docs do not prescribe it and the
    // current planner heuristic (HNSW preferred for n >= ~100 without a
    // multi-key sort) already honors the assertion.
    const pool = await getPool();

    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    await seedThousandChunks(pool, collection, doc);

    // #167: the index is created AFTER the seed, not before.
    //
    // Measured: with the index already there, seeding 1000 rows took 17.2 s, while
    // creating the index costs 1 ms. Each INSERT paid HNSW graph maintenance, one at a
    // time, which is exactly why the pgvector docs recommend building the index
    // AFTER loading the data. The test took ~29 s against a 30 s `testTimeout`:
    // 97% of the budget, which produces a timeout on its own, with no defect in the code.
    //
    // F-8 is still satisfied. What it requires is that the index EXISTS before the
    // EXPLAIN (so that an environment freshly created by `npm run db:push` still
    // observes it), not that it is created before the seed. The order was never the requirement.
    await ensureHnswIndex(pool);

    // Smoke: retrieve still works against the seeded corpus. We do this
    // OUTSIDE the SET LOCAL transaction so the smoke succeeds regardless
    // of the planner-pinning experiment below.
    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'chunk_0', top_k: 3 });
    await expect(r.retrieve(params)).resolves.toBeDefined();

    interface PlanNode {
      'Node Type': string;
      'Index Name'?: string;
      Plans?: PlanNode[];
    }
    const walkPlan = (node: PlanNode, pred: (n: PlanNode) => boolean): boolean => {
      if (pred(node)) return true;
      return (node.Plans ?? []).some((child) => walkPlan(child, pred));
    };
    const detectHnsw = (p: PlanNode): boolean =>
      walkPlan(
        p,
        (node) =>
          (node['Node Type']?.includes('Index Scan') ?? false) &&
          /hnsw|embeddings_vector/i.test(node['Index Name'] ?? ''),
      );

    // EXPLAIN SQL mirrors the production SELECT/JOIN structure but DROPS
    // the c.id ASC tie-breaker (which forces a Sort node and disqualifies
    // HNSW — see drift event D-001 above). This proves HNSW is reachable
    // under hostile `SET LOCAL enable_seqscan = off`; production's
    // tie-breaker SQL is exercised separately via the smoke retrieve()
    // call above plus the byte-equivalence spy unit test.
    const HNSW_REACH_SQL = `EXPLAIN (FORMAT JSON) SELECT
        c.id, c.text, c.index, c.metadata,
        c.document_id, d.name AS document_name, d.metadata AS document_metadata,
        1 - (e.vector <=> $1::vector) AS score
      FROM embeddings e
        JOIN chunks c ON c.id = e.chunk_id
        JOIN documents d ON d.id = c.document_id
      ORDER BY e.vector <=> $1::vector ASC
      LIMIT $2`;

    // F-1 fix: borrow a dedicated client + transaction-scoped SET LOCAL +
    // EXPLAIN. Pattern: pgvector docs LITERAL.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let hasHnswScan: boolean;
      try {
        await client.query('SET LOCAL enable_seqscan = off');

        // #167: ANALYZE on the THREE tables of the JOIN, and BEFORE the first EXPLAIN.
        //
        // What there was: `ANALYZE embeddings` only as a retry, after it had already
        // failed once. Two weaknesses, and the failure in ~1 of 11 full lane runs
        // survived both.
        //
        // (a) ONE TABLE SHORT. The query JOINs `embeddings` with `chunks` and
        //     `documents`. Analysing only the first leaves the other two with an
        //     empty `pg_statistic` right after the seed's TRUNCATE, and it is their
        //     cardinality that decides the JOIN ORDER. If the planner decides to
        //     drive from `chunks`, the vector index of `embeddings` is no longer
        //     applicable, and no `enable_seqscan = off` brings it back: the decision
        //     that excludes HNSW happens one level ABOVE the scan. ADR D3 decided
        //     "no ANALYZE" citing the pgvector docs, which speak of HNSW **itself**.
        //     The JOIN order was not in question there.
        //
        // (b) TOO LATE. As a retry, ANALYZE only remedied what had already gone
        //     wrong. Before the EXPLAIN, it removes the variable instead of reacting to it.
        //
        // This does NOT loosen the test: a production table HAS statistics (autovacuum
        // collects them). A freshly truncated table, with no statistics at all, is
        // what was the unreal state. The assertion became closer to production, not further.
        //
        // HONEST ABOUT THE LIMIT: the failure does not reproduce on demand (1 in 11), so
        // this is a hypothesis-driven mitigation, not a proven root cause. What proves
        // or refutes it is the plan capture below, on the next occurrence.
        await client.query('ANALYZE embeddings, chunks, documents');

        const probe = `[${stubEmbed('chunk_0').join(',')}]`;
        const explain = await client.query<{
          'QUERY PLAN': { Plan: PlanNode }[];
        }>(HNSW_REACH_SQL, [probe, 3]);
        const plan = explain.rows[0]!['QUERY PLAN'][0]!.Plan;
        hasHnswScan = detectHnsw(plan);

        // #167: the CHOSEN PLAN goes into the failure message.
        //
        // Before, the assertion was a bare boolean and the failure only said
        // `expected false to be true`. In a test that does not reproduce on demand, that
        // message throws away exactly what decides the diagnosis: WHICH plan
        // Postgres chose. Each occurrence cost a full lane run and taught
        // nothing. Now the first failure already delivers the whole plan.
        expect(
          hasHnswScan,
          'the planner should reach the HNSW index under enable_seqscan = off; ' +
            `chosen plan:\n${JSON.stringify(plan, null, 2)}`,
        ).toBe(true);
      } catch (e) {
        // EC-5 absorbed: best-effort ROLLBACK before re-throwing.
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
      // EC-6 absorbed: COMMIT per pgvector docs LITERAL.
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  // ---- M4: NULL-safe negation against real pgvector (the gap r2r never tested) ----

  it('integration_filter_ne_absent_key_matches_real_pgvector — $ne matches rows lacking the key', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', { metadata: { color: 'red' } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'alpha', { metadata: { color: 'blue' } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'alpha', { metadata: {} }), // absent key
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 10, filter: { color: { $ne: 'red' } } });
    const out = await r.retrieve(params);
    // blue + the absent-key row match $ne:'red'; the red row is excluded.
    expect(out).toHaveLength(2);
    const colors = out.map((c) => (c.metadata as { color?: string }).color ?? '(absent)').sort();
    expect(colors).toEqual(['(absent)', 'blue']);
  });

  it('integration_filter_not_absent_key_matches_real_pgvector — $not matches rows lacking the key', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', { metadata: { color: 'red' } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'alpha', { metadata: { color: 'blue' } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'alpha', { metadata: {} }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 10, filter: { $not: { color: 'red' } } });
    const out = await r.retrieve(params);
    expect(out).toHaveLength(2);
    const colors = out.map((c) => (c.metadata as { color?: string }).color ?? '(absent)').sort();
    expect(colors).toEqual(['(absent)', 'blue']);
  });

  it('integration_filter_not_operator_object_absent_key_matches — $not over {$gt} matches absent-key rows', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', { metadata: { score: 9 } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'alpha', { metadata: { score: 1 } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 2, 'alpha', { metadata: {} }), // absent score
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    // {$not:{score:{$gt:5}}} = NOT(score>5) → score<=5 OR score absent (Mongo semantics).
    const params = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 10, filter: { $not: { score: { $gt: 5 } } } });
    const out = await r.retrieve(params);
    // score:1 (<=5) + the absent-score row match; score:9 (>5) is excluded.
    expect(out).toHaveLength(2);
    const scores = out.map((c) => (c.metadata as { score?: number }).score ?? -1).sort((a, z) => a - z);
    expect(scores).toEqual([-1, 1]); // -1 = absent
  });

  it('integration_filter_eq_no_regression_real_pgvector — $eq still excludes absent-key rows', async () => {
    const pool = await getPool();
    const collection = makeCollectionRow();
    const doc = makeDocumentRow(collection['id'] as string);
    const chunks = [
      makeChunkRow(doc['id'] as string, collection['id'] as string, 0, 'alpha', { metadata: { color: 'red' } }),
      makeChunkRow(doc['id'] as string, collection['id'] as string, 1, 'alpha', { metadata: {} }),
    ];
    await seedCorpus(pool, collection, [doc], chunks);

    const r = createVectorRetriever({ pool, embedder: stubEmbedder });
    const params = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 10, filter: { color: 'red' } });
    const out = await r.retrieve(params);
    // $eq is NOT NULL-safe: only the red row matches; the absent-key row is excluded.
    expect(out).toHaveLength(1);
    expect((out[0]?.metadata as { color?: string }).color).toBe('red');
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
        c['id'],
        c['name'],
        c['description'],
        c['is_default'],
        c['context_aware'],
        c['metadata_schema'],
        c['pages_hosted_limit_monthly'],
        c['pages_processed_limit_monthly'],
        c['pages_hosted_limit_max'],
        c['pages_processed_limit_max'],
        c['limit_exceeded_at'],
      ],
    );
  }
  for (const d of docs) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, external_id, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        d['id'],
        d['collection_id'],
        d['status'],
        d['current_step'],
        d['name'],
        d['external_id'],
        d['source_type'],
        d['source_uri'],
        d['size_bytes'],
        d['page_count'],
        d['chunk_count'],
        JSON.stringify(d['metadata']),
        d['errors'], // text[] — pg driver handles JS array natively
      ],
    );
  }
  for (const chunk of chunks) {
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        chunk['id'],
        chunk['document_id'],
        chunk['collection_id'],
        chunk['index'],
        chunk['text'],
        JSON.stringify(chunk['metadata']),
        chunk['token_count'],
        chunk['page_number'],
        chunk['section_title'],
      ],
    );
    const emb = makeEmbeddingRow(chunk['id'] as string, chunk['text'] as string);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1, $2, $3, $4, $5, $6::vector)`,
      [emb['id'], emb['chunk_id'], emb['provider'], emb['model'], emb['dimensions'], emb['vector']],
    );
  }
  void STUB_DIM; // keep import live (used by makeEmbeddingRow indirectly)
}

/* ============================================================ */
/* R1.4.x.2 T4.1 (F-3 + EC-3 absorbed): seed ≥1000 chunks with   */
/* batched multi-VALUES INSERT. Plain serial INSERT loop for     */
/* 1000 rows is ~30s wall time — unacceptable for CI. Batched    */
/* (200 rows per query, 5 batches) brings this to ~3s and stays  */
/* well below the pg parameter cap (~64k per query — we use      */
/* 9 params/chunk × 200 = 1800 params per batch).                */
/* ============================================================ */
async function seedThousandChunks(
  pool: Awaited<ReturnType<typeof getPool>>,
  collection: Record<string, unknown>,
  doc: Record<string, unknown>,
): Promise<void> {
  // F-3 absorbed: per blueprint Q8 / pgvector docs LITERAL ("if the table
  // is small, a table scan may be faster"), 1000 rows is safely above the
  // small-table threshold. ANALYZE is NOT called nominally (ADR D3 — not
  // required by pgvector docs); the scenario does a single defensive
  // ANALYZE-and-retry only if the first EXPLAIN returns a non-HNSW plan
  // (EC-2 absorbed).
  const SEED_COUNT = 1000;
  const BATCH_SIZE = 200;

  // Collection + doc are one row each — keep them simple via seedCorpus.
  await seedCorpus(pool, collection, [doc], []);

  for (let batchStart = 0; batchStart < SEED_COUNT; batchStart += BATCH_SIZE) {
    const batchEnd = Math.min(batchStart + BATCH_SIZE, SEED_COUNT);
    const chunkRows: string[] = [];
    const chunkParams: unknown[] = [];
    const embRows: string[] = [];
    const embParams: unknown[] = [];

    for (let i = batchStart; i < batchEnd; i++) {
      const chunk = makeChunkRow(
        doc['id'] as string,
        collection['id'] as string,
        i,
        `chunk_${i}`,
      );
      const cp = chunkParams.length;
      chunkRows.push(
        `($${cp + 1}, $${cp + 2}, $${cp + 3}, $${cp + 4}, $${cp + 5}, $${cp + 6}, $${cp + 7}, $${cp + 8}, $${cp + 9})`,
      );
      chunkParams.push(
        chunk['id'],
        chunk['document_id'],
        chunk['collection_id'],
        chunk['index'],
        chunk['text'],
        JSON.stringify(chunk['metadata']),
        chunk['token_count'],
        chunk['page_number'],
        chunk['section_title'],
      );

      const emb = makeEmbeddingRow(chunk['id'] as string, chunk['text'] as string);
      const ep = embParams.length;
      embRows.push(
        `($${ep + 1}, $${ep + 2}, $${ep + 3}, $${ep + 4}, $${ep + 5}, $${ep + 6}::vector)`,
      );
      embParams.push(
        emb['id'],
        emb['chunk_id'],
        emb['provider'],
        emb['model'],
        emb['dimensions'],
        emb['vector'],
      );
    }

    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ${chunkRows.join(',')}`,
      chunkParams,
    );
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ${embRows.join(',')}`,
      embParams,
    );
  }
}
