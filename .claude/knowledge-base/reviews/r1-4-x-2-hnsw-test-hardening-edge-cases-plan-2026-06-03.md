# Edge Case Review — r1-4-x-2-hnsw-test-hardening v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-plan.md` v1.0
Tasks analisadas: 7 (T1.1, T2.1, T3.1, T4.1, T5.1, T6.1, T7.1)
Edge cases encontrados: 8 (MUST FIX: 2, SHOULD TEST: 4, DOCUMENT: 2)

## MUST FIX

### EC-1: T1.1 buildRetrieveSql SQL byte-equivalence NÃO testada explicitamente

- **Task afetada:** T1.1 (D1)
- **Família:** State / Contract
- **Cenário:** Plan T1.1 acceptance says "Vector-retriever fake-pool tests continuam green (SQL byte-equivalente)". MAS — the existing fake-pool tests assert SQL contains specific fragments (`'$1::vector'`, `'WHERE ...'`, etc.), NÃO byte-equivalence character-by-character. After refactor, helper produces semantically equivalent SQL but COULD differ em whitespace, indentation, or `WHERE` clause ordering. F-2's WHOLE purpose was to eliminate production↔test SQL DRIFT — if we don't ASSERT byte-equivalence em a new test, F-2 fix is structurally weak (same anti-pattern as F-2 itself).
- **Impacto:** Future refactor de helper could silently diverge from vector-retriever.ts string; F-9 test would EXPLAIN one SQL while production runs another; HNSW assertion passes em test mas could miss in production. F-2 root cause not actually closed.
- **Fix sugerido:** Add to T1.1 RED tests: **`buildRetrieveSql_output_matches_vector_retriever_emitted_sql`** — capture `sql` via spy on `pool.query` em fake-pool test, compare byte-by-byte to `buildRetrieveSql(...)` output with same placeholders. 1 new test, ~10 LoC.

### EC-2: T2.1 + T4.1 ordering — ensureHnswIndex DEVE rodar ANTES de seed (planner stats; index on populated vs empty)

- **Task afetada:** T2.1 (uses both helpers) + T3.1 (defines ensureHnswIndex) + T4.1 (defines seedThousandChunks)
- **Família:** Timing / Ordering
- **Cenário:** Plan T2.1 Deep Dive shows order: `await ensureHnswIndex(pool); await seedThousandChunks(...);` — OK at first glance. MAS — if a prior test run already populated the embeddings table AND the index was dropped between runs, creating HNSW on a populated table is significantly slower (full rebuild). Plus: per pgvector docs (blueprint Q8 LITERAL "it's faster to create an index after loading your initial data"), index creation ORDER matters: in production, seed FIRST, index SECOND. But in test setup, idempotent CREATE IF NOT EXISTS means: if index exists (likely), seedThousandChunks adds rows AFTER index — pgvector docs prefer reverse. Performance impact unclear; correctness OK.
- **Impacto:** Test reliability: HNSW index on empty table may have worse planner stats than HNSW índice built on populated table. Could cause F-3 fix (≥1000 rows) to be INSUFFICIENT to trigger HNSW selection — flaky.
- **Fix sugerido:** Update T2.1 acceptance criterion: explicit comment in test body documenting order rationale + add fallback assertion: if `hasHnswScan === false` after `SET LOCAL`, RUN `ANALYZE embeddings` and retry ONCE before failing. ~10 LoC defensive retry. OR explicitly DROP + RECREATE índice post-seed in test (slower but autoritative per pgvector docs).

## SHOULD TEST

### EC-3: T4.1 1000 INSERTs serial = ~30s+ wall time — batch para reduzir

- **Task afetada:** T4.1
- **Teste sugerido:** Para evitar test runtime explosion (CI budget), use multi-row VALUES insertion ou COPY pattern:
  ```ts
  // Build chunks array, then single INSERT
  await pool.query(
    `INSERT INTO chunks (id, ...) VALUES ${chunks.map((_, i) => 
      `($${i*N+1}, $${i*N+2}, ...)`).join(',')}`,
    flatParams,
  );
  ```
  Same for embeddings table. Wall time goes from ~30s para ~3s. Required for CI.

### EC-4: T5.1 dogfood grep patterns são genéricos — false positive risk

- **Task afetada:** T5.1
- **Teste sugerido:** Patterns como `grep "pool.connect()" tests/integration/retrievers/vector-retriever.integration.test.ts` matcham QUALQUER occurrence — incluindo comments OR strings literais nos outros 7 scenarios. Tighten:
  - F-1: `grep -E "await\s+pool\.connect\(\)" file` + `grep -E "client\.query\('BEGIN'\)" file` + `grep -E "client\.query\('ROLLBACK'\)" file` (3 specific checks)
  - F-2: `grep "buildRetrieveSql" file` + adicionar check que `_internal/build-retrieve-sql.ts` exporta function (não apenas presença de palavra)
  - F-3: `grep -E "SEED_COUNT\s*=\s*1000|new Array\(1000\)\.fill" file`
  - F-8: `grep "ensureHnswIndex" tests/integration/_helpers/db.ts` + verify it's `export async function`

### EC-5: T2.1 ROLLBACK em finally NÃO acontece se await client.query throws antes de BEGIN

- **Task afetada:** T2.1
- **Teste sugerido:** Plan Deep Dive structure:
  ```ts
  try {
    await client.query('BEGIN');
    ...
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  ```
  Se `BEGIN` throws (e.g., pool exhausted, connection refused, network jitter), `client.release()` runs but transaction never started. OK — no orphan tx. MAS — se EXPLAIN throws AFTER BEGIN but BEFORE ROLLBACK, no ROLLBACK executes; finally only releases. asyncpg's transaction state on the released conn is "implicitly aborted" — but explicit ROLLBACK em catch is more defensive. Pattern:
  ```ts
  try {
    await client.query('BEGIN');
    try {
      // SET LOCAL + EXPLAIN
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
    await client.query('ROLLBACK'); // happy path read-only
  } finally {
    client.release();
  }
  ```

### EC-6: T2.1 ROLLBACK semantically odd post-EXPLAIN (read-only); pgvector docs say COMMIT

- **Task afetada:** T2.1
- **Teste sugerido:** Plan D2 ADR + Deep Dive use `ROLLBACK` ("EXPLAIN é read-only; ROLLBACK > COMMIT"). MAS — blueprint Q8 LITERAL quote from pgvector docs: "BEGIN; SET LOCAL enable_seqscan = off; SELECT ... **COMMIT;**". The DOCS use COMMIT. Both are SEMANTICALLY equivalent for read-only EXPLAIN (no row writes), BUT using COMMIT matches the authoritative pattern verbatim. Inquebrável Rule 3 honesty: if we cite pgvector docs as autoritative, follow them. Switch ROLLBACK → COMMIT em T2.1 Deep Dive.

## DOCUMENT

### EC-7: T2.1 pgvector pode AINDA escolher seq scan em 1000 rows (planner heuristics)

- **Risco aceito:** Per blueprint Q8 LITERAL "if the table is small, a table scan may be faster" — 1000 ainda é "small" em algumas distribuições. SET LOCAL enable_seqscan = off forces planner away from seq scan, mas planner pode ainda pick bitmap heap scan OR sequential scan via tablesample. Test asserts `Index Scan` matching `embeddings_vector_hnsw` — passes only if HNSW chosen. Acceptable risk: if test flakes em Postgres 17+, fallback to: `enable_bitmapscan = off` + `enable_indexonlyscan = on` to maximally constrain planner. Document em test JSDoc as future remediation step.

### EC-8: T6.1 CONTRIBUTING.md NÃO existe — task creates NEW file

- **Risco aceito:** Verified via `ls CONTRIBUTING.md` — file does NOT exist. Plan T6.1 says "CONTRIBUTING.md — NEW OR extend existing". Task should EXPLICITLY say NEW. Plus ADR consideration: should this slice create CONTRIBUTING.md (zero LoC currently, just our 15-LoC section)? OR defer until project has multiple docs to consolidate? Risk aceito: starting CONTRIBUTING.md with single section is fine; future slices add as needed. Document como NEW (not extend) em T6.1.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T1.1 (buildRetrieveSql) | 1 | 1 (EC-1) | 0 | 0 |
| T2.1 (HNSW test rewrite) | 4 | 1 (EC-2) | 2 (EC-5, EC-6) | 1 (EC-7) |
| T3.1 (ensureHnswIndex) | 0 (caught via EC-2) | 0 | 0 | 0 |
| T4.1 (seedThousandChunks) | 1 | 0 | 1 (EC-3) | 0 |
| T5.1 (dogfood script) | 1 | 0 | 1 (EC-4) | 0 |
| T6.1 (CONTRIBUTING.md) | 1 | 0 | 0 | 1 (EC-8) |
| T7.1 (validation) | 0 | 0 | 0 | 0 |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **2 MUST FIX**: EC-1 (SQL byte-equivalence test missing — F-2 não closed estruturalmente) + EC-2 (index/seed ordering with fallback) — ambos defensive. Cost: ~25 LoC total.
- **4 SHOULD TEST**: EC-3 (batch insert perf), EC-4 (grep anchoring), EC-5 (defensive rollback), EC-6 (COMMIT vs ROLLBACK per docs literal) — quick wins. Cost: ~40 LoC total.
- **2 DOCUMENT**: EC-7 (planner heuristics edge), EC-8 (CONTRIBUTING.md = NEW) — viram inline notes/ADRs. Custo: ~0 LoC.

Após user absorver 2 MUST FIX + 4 SHOULD TEST + 2 DOCUMENT, bump plan v1.0 → v1.1 e prosseguir para `/deps-audit r1-4-x-2-hnsw-test-hardening` (esperado PASS — slice de hardening sem novas deps) + `/plan-confidence`.
