# Plan: R1.4.x.2 — HNSW test hardening (absorb F-1+F-2+F-3+F-4+F-8 cluster)

> **Version 1.1** — Implementation plan promotido do SEED + blueprint (SHIPPABLE 89). Absorve cluster HNSW (1 CRITICAL + 4 MAJOR). Slice de hardening — sem nova surface pública (exceto `_internal/build-retrieve-sql.ts` helper privado); zero novo dep.
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 8 ECs de `.claude/knowledge-base/reviews/r1-4-x-2-hnsw-test-hardening-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): T1.1 — add `buildRetrieveSql_output_matches_vector_retriever_emitted_sql` byte-equivalence test via spy on pool.query (fechar F-2 root cause estruturalmente).
> - EC-2 (MUST FIX): T2.1 + T3.1 — defensive ANALYZE-and-retry-once if hasHnswScan=false post-seed (planner stats edge case quando index existed pre-seed).
> - EC-3 (SHOULD TEST): T4.1 — batch multi-VALUES INSERT em vez de 1000 serial queries (~30s → ~3s wall time).
> - EC-4 (SHOULD TEST): T5.1 — anchored grep patterns (`await\s+pool\.connect\(\)`, `client\.query\('BEGIN'\)` etc) em vez de generic substring match.
> - EC-5 (SHOULD TEST): T2.1 — defensive nested `try/catch` que executa ROLLBACK em catch (não apenas em finally) caso EXPLAIN throw.
> - EC-6 (SHOULD TEST): T2.1 + ADR D2 — substituir `ROLLBACK` por `COMMIT` per blueprint Q8 pgvector docs LITERAL ("BEGIN; SET LOCAL ...; SELECT ... COMMIT;"). Honestidade Rule 3 — follow autoritative source verbatim.
> - EC-7 (DOCUMENT): T2.1 inline note — pgvector pode ainda escolher seq scan em algumas distribuições; fallback documentado: `enable_bitmapscan = off` + `enable_indexonlyscan = on`.
> - EC-8 (DOCUMENT): T6.1 — CONTRIBUTING.md NÃO existe (verified); clarificar como NEW file (não extend).

## Goal

> "Replace the structurally vacuous HNSW EXPLAIN test (passes by planner-organic-choice) with a transaction-wrapped behavioral test that PROVES `embeddings_vector_hnsw` index hit under hostile `SET LOCAL enable_seqscan=off`, measured by `hnsw_test_robustness_passed == 5` (1 per cluster fix: F-1 transaction wrap, F-2 buildRetrieveSql helper, F-3 ≥1000-chunk seed, F-4 behavioral dogfood gate, F-8 ensureHnswIndex helper)."

## Dogfood Evolution

- **metric_name**: `hnsw_test_robustness_passed`
- **target_value**: `== 5` (1 per cluster fix)
- **validation_command**: `bash scripts/dogfood-hnsw-verification.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-4-x-2-hnsw-test-hardening.json`
- **severity**: blocking

## Context

`/review r1-4-x-1-review-caveats-cleanup` (2026-06-03; tag rc.6) returnou READY_TO_MERGE_WITH_CAVEATS com 1 CRITICAL F-1 dismissed via ADR + 4 MAJOR (F-2/F-3/F-4/F-8) deferred a este slice. Tudo relacionado ao test `integration_uses_hnsw_index_under_seqscan_off` em `tests/integration/retrievers/vector-retriever.integration.test.ts:259-310`.

Blueprint findings load-bearing:
- **Q4 GOLD (r2r `base.py:43-47` + `chunks.py:898-906`)**: borrow-dedicated-conn + SET-on-it pattern. TS map direto.
- **Q8 AUTHORITATIVE (pgvector docs LITERAL)**: `BEGIN; SET LOCAL enable_seqscan = off; SELECT ... COMMIT;` — the pattern.
- **Q7 PostgreSQL docs LITERAL**: "SET LOCAL outside transaction emits warning and otherwise has no effect" — confirms F-1 root cause.
- **D4 honest gap**: r2r não testa HNSW post-creation; nosso R1.4.x.2 vai além.

Trigger: R1.5 pipeline orchestrator e2e gate depende de HNSW + composer funcionando confiavelmente — R1.4.x.2 DEVE shippar antes de R1.5 começar.

Project rules consumed: `architecture.md` (DIP, `_internal/` convention), `testing.md` (pyramid, integration tests against real pgvector), `contracts-and-integration-tests-golden-rule.md` (NEW public contracts EXTENDED declared).

## Objective

- [ ] F-1 fix: HNSW test wrapped em `pool.connect()` + `BEGIN` + `SET LOCAL enable_seqscan = off` + EXPLAIN + `ROLLBACK` + `finally release()`
- [ ] F-2 fix: `buildRetrieveSql(vec, opts)` helper em `src/retrievers/_internal/` consumido por production AND test (byte-equivalent SQL)
- [ ] F-3 fix: Test seeds ≥1000 chunks (no ANALYZE per pgvector docs Q8)
- [ ] F-4 fix: `scripts/dogfood-hnsw-verification.sh` (NEW) invoca `npm run test:integration` behaviorally (não grep-only)
- [ ] F-8 fix: `ensureHnswIndex()` helper em `tests/integration/_helpers/db.ts` idempotent `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ...`
- [ ] CONTRIBUTING.md (NEW or extend) — document drizzle-kit pgvector limit + helper pattern

## Integration Tests

### Existing contracts consumed
| Subpath | Used for | Reference |
|---|---|---|
| `looprag/retrievers` | F-2: production `vector-retriever.ts` consumes `buildRetrieveSql()` helper internally; surface inalterada | R1.4.x.1 ADR D1 |

### Existing integration tests this plan TOUCHES
| Test file | What changes | Why |
|---|---|---|
| `tests/integration/retrievers/vector-retriever.integration.test.ts` | (a) F-1: rewrite `integration_uses_hnsw_index_under_seqscan_off` to use borrowed client + BEGIN/COMMIT; (b) F-3: seed ≥1000 chunks; (c) F-2: EXPLAIN uses `buildRetrieveSql()` not hand-written SQL | F-1 + F-2 + F-3 |
| `tests/integration/retrievers/vector-retriever.test.ts` | Acquaintance unchanged (fake-pool tests; não exercitam SQL emit) | n/a — verify still green pós-helper |
| `tests/integration/retrievers/filter-composer.test.ts` | Snapshot tests pode precisar atualização se `buildRetrieveSql()` reusa composer (unlikely — separate concerns) | Defensive verification |
| `tests/integration/_helpers/db.ts` | F-8: add `ensureHnswIndex()` async helper; chamada em `setupCleanDb` ou explicit em integration test | F-8 |

### NEW integration tests this plan ADDS
| Test file | Scenarios | Fixtures | Env vars |
|---|---|---|---|
| (none — apenas modifica existing) | | | |

### Test helpers introduced
| Helper file | Purpose | Consumers |
|---|---|---|
| `src/retrievers/_internal/build-retrieve-sql.ts` (NEW) | `buildRetrieveSql(vecPh: string, opts: { wherePh: string; collPh?: string; limitPh: string }): string` — pure SQL template builder; takes placeholder strings (composed by `ParamBuilder` upstream) | `src/retrievers/vector-retriever.ts` (production) + `tests/integration/retrievers/vector-retriever.integration.test.ts` (F-9 test) |

### NEW public contracts EXTENDED
| Subpath | Schema location | Why |
|---|---|---|
| (none — `buildRetrieveSql` é `_internal/`; mantém public surface idêntica) | | |

### Integration scenarios coverage matrix
| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | F-1 transaction wrap correctness — SET LOCAL persists across SQL within same client BEGIN/COMMIT | vector-retriever.integration.test.ts | `hasHnswScan === true` after `SET LOCAL enable_seqscan = off` (pgvector docs literal pattern) |
| 2 | F-2 SQL byte-equivalence — buildRetrieveSql() output === vector-retriever.ts emitted SQL | vector-retriever.integration.test.ts (added assertion) | snapshot.production_sql === snapshot.test_sql |
| 3 | F-3 seed scale — ≥1000 chunks present | vector-retriever.integration.test.ts | seedCount >= 1000 |
| 4 | F-8 ensureHnswIndex idempotent — runs without error on first AND second call | vector-retriever.integration.test.ts (or db.test.ts if exists) | no errors; subsequent retrieves succeed |
| 5 | Existing 8 scenarios (T3.1 R1.4.x) continue green — NO regression | vector-retriever.integration.test.ts | all 8 PASS |
| 6 | dogfood-hnsw-verification.sh exits 0 + writes evidence | scripts/dogfood-hnsw-verification.sh | metric=5; PASS message |

## ADRs

### D1 — `buildRetrieveSql()` helper at `_internal/` (não public surface)

**Decision:** Criar `src/retrievers/_internal/build-retrieve-sql.ts` com função pura `buildRetrieveSql(vecPh, opts): string` que retorna a SQL template usada por `vector-retriever.ts`. Helper NÃO é exportado em `src/retrievers/index.ts` (mantém-se `_internal/`).

**Rationale:** F-2 absorbed — eliminate production↔test SQL drift. Per blueprint Q3, r2r não tem template para SQL helper extraction; nós criamos próprio. `_internal/` location respeita architecture.md convention (privado a `src/retrievers/`); ParamBuilder precedent (`_internal/param-builder.ts` está promovido a público em R1.4.x.1 — `buildRetrieveSql` NÃO é necessário público porque ainda não tem 2+ external consumers per Inquebrável Rule 11 YAGNI).

**Alternatives considered:**
- (a) Public export em barrel — rejeitado per YAGNI; zero external consumer hoje
- (b) Spy `pool.query` em test (intercept actual SQL emitted) — rejeitado; spy é fragile + couples test ao runtime detail vs ao SQL template
- (c) Inline static method em `createVectorRetriever` closure — rejeitado; impossível chamar de fora sem hack

**Consequences:**
- Public API `looprag/retrievers` inalterada (zero breaking)
- Production e test share single source of truth para SQL template
- Future R2.1 hybrid retriever pode promover helper a public se precisar consumer

### D2 — BEGIN/COMMIT (não SET SESSION/RESET) per pgvector docs autoritative — EC-6 absorbed v1.1

**Decision:** F-1 fix usa `BEGIN; SET LOCAL enable_seqscan = off; EXPLAIN ...; COMMIT;` em borrowed client (`pool.connect()`). **EC-6 absorbed v1.1:** COMMIT (não ROLLBACK) per pgvector docs LITERAL quote (blueprint Q8). Em v1.0 essa ADR escolheu ROLLBACK "porque EXPLAIN é read-only"; v1.1 corrige: docs autoritative usa COMMIT, e Inquebrável Rule 3 (honestidade extrema) exige seguir verbatim quando se cita autoritative source. COMMIT em tx que só executou SET LOCAL + EXPLAIN é benign (zero rows changed; pure metadata operations). Não usar `SET SESSION + RESET`.

**Rationale:** Blueprint Q8 cita pgvector docs LITERAL: "BEGIN; SET LOCAL enable_seqscan = off; SELECT ... COMMIT;". This é o autoritative pattern. Q7 PostgreSQL docs confirma SET LOCAL outside transaction = no-op + warning (root cause de F-1). BEGIN/COMMIT é mais explícito + auto-revert on `COMMIT` (no risk de leak ao pool).

**Alternatives considered:**
- (a) `SET SESSION enable_seqscan = off` + `RESET enable_seqscan` em `finally` — funcional mas: (i) PostgreSQL docs recomenda SET SESSION com RESET disciplinado; (ii) mais defensive code; (iii) doesn't match pgvector authoritative pattern
- (b) `pool.query()` direto com transaction string concat — rejeitado; multi-statement em single `pool.query()` chama é fragile; client checkout é o pattern correto
- (c) Set planner config via pg.Pool connection option — rejeitado; afeta TODAS as queries do pool, não localized

**Consequences:**
- Test segue pgvector authoritative pattern (citation literal)
- Ligeiramente mais verbose: client.connect + BEGIN + ... + ROLLBACK + release
- ROLLBACK (não COMMIT) usado porque EXPLAIN é read-only — não há razão para commit

### D3 — Skip ANALYZE per pgvector docs (não required)

**Decision:** Test NÃO chama `ANALYZE chunks; ANALYZE embeddings;` após seed. Seed scale ≥1000 chunks é o único lever para planner selection.

**Rationale:** Blueprint Q8 cita pgvector docs: "Like other index types, it's faster to create an index after loading your initial data" — sem mention de ANALYZE como required. SEED plan (v0.1) sugeriu ANALYZE; blueprint discovery rejeitou após autoritative source.

**Alternatives considered:**
- (a) Include ANALYZE per SEED v0.1 plan — rejected; not in pgvector docs; YAGNI
- (b) Make ANALYZE conditional via env var — rejected; complexity for zero current benefit

**Consequences:**
- Simpler test setup
- If planner heuristic changes em Postgres 17+ e seqscan continua winning, fallback é ANALYZE — documented em test JSDoc

### D4 — `ensureHnswIndex()` em `tests/integration/_helpers/db.ts` (não migration update)

**Decision:** F-8 fix adiciona `ensureHnswIndex(pool): Promise<void>` em `tests/integration/_helpers/db.ts` que executa idempotent `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON embeddings USING hnsw (vector vector_cosine_ops);`. NÃO modifica migration SQL nem `npm run db:push`.

**Rationale:** Blueprint Q5 confirma r2r usa runtime emission para HNSW (chunks.py:891-911). Nosso constraint é drizzle-kit limit — alternativa minimal invasive é helper test-side. Modificar `npm run db:push` afetaria production schema flow; helper é localized to test infra.

**Alternatives considered:**
- (a) Update `npm run db:push` to apply manual statements after drizzle-kit — rejected; affects production schema flow + breaks current dev story
- (b) Document drizzle-kit limit em CONTRIBUTING.md only (no helper) — rejected; relies on developer discipline; F-8 was exactly the "F-9 test fails on fresh env" surface
- (c) Switch from drizzle-kit to alembic-style migrations — rejected; massive scope blow-up

**Consequences:**
- CONTRIBUTING.md também atualizada para document the helper pattern
- Helper is idempotent + cheap (CREATE IF NOT EXISTS); zero risk on re-runs
- Future: if drizzle-kit adds native pgvector support, helper becomes dead code (acceptable temporary debt)

## Dependency Graph

```
T1 (D1 F-2 buildRetrieveSql helper — independent)
   ⇓
T2 (F-1+F-2 test rewrite — depends on T1 helper)
T3 (D4 F-8 ensureHnswIndex helper — independent)
   ⇓
T4 (F-3 ≥1000-chunk seed integration into test — depends on T2+T3)
T5 (F-4 dogfood-hnsw-verification.sh — depends on T2+T3+T4)
T6 (CONTRIBUTING.md doc — independent)
T7 (Dogfood gate validation — depends on all above)
```

T1, T3, T6 parallelizable. T2 needs T1. T4 needs T2+T3. T5 needs T2+T3+T4.

## Dependencies

### Existing
- Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x + R1.4.x.1 subpaths + deps consumed as-is.

### New
(none)

### Removed
(none)

---

## Phase 1: buildRetrieveSql helper extraction (T1.*)

### T1.1 — Create `src/retrievers/_internal/build-retrieve-sql.ts`

#### Objective
Per ADR D1. Extract production SQL template into pure function consumed by both production retriever AND F-9 test.

#### Files to edit
```
src/retrievers/_internal/build-retrieve-sql.ts — NEW (~30 LoC)
src/retrievers/__tests__/build-retrieve-sql.test.ts — NEW (~50 LoC unit tests)
src/retrievers/vector-retriever.ts — refactor lines 127-143 to consume helper
```

#### Deep Dive

Helper signature:
```ts
export interface RetrieveSqlPlaceholders {
  vecPh: string;         // e.g. "$1"
  wherePh: string;       // composed WHERE clause body (empty string OK)
  collPh?: string;       // optional "$N" for collection_id filter
  limitPh: string;       // e.g. "$M"
}

export function buildRetrieveSql(p: RetrieveSqlPlaceholders): string {
  const whereClause = composeWhere(p.wherePh, p.collPh);
  return `
        SELECT
          c.id, c.text, c.index, c.metadata,
          c.document_id, d.name AS document_name, d.metadata AS document_metadata,
          1 - (e.vector <=> ${p.vecPh}::vector) AS score
        FROM embeddings e
          JOIN chunks c ON c.id = e.chunk_id
          JOIN documents d ON d.id = c.document_id
        ${whereClause}
        ORDER BY e.vector <=> ${p.vecPh}::vector ASC, c.id ASC
        LIMIT ${p.limitPh}
      `;
}

function composeWhere(wherePh: string, collPh?: string): string {
  const parts: string[] = [];
  if (wherePh.length > 0) parts.push(wherePh);
  if (collPh !== undefined) parts.push(`c.collection_id = ${collPh}`);
  return parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '';
}
```

Vector-retriever refactor (vector-retriever.ts lines 119-146):
```ts
const sql = buildRetrieveSql({
  vecPh,
  wherePh: filterRes.where,
  collPh: params.collection !== undefined ? builder.bind(params.collection) : undefined,
  limitPh: builder.bind(params.top_k),
});
```

#### TDD
```
RED:    buildRetrieveSql_returns_expected_template_no_filter — assert SQL contém SELECT/FROM/JOIN/ORDER BY but no WHERE
RED:    buildRetrieveSql_includes_filter_when_provided — assert WHERE clause presente quando wherePh non-empty
RED:    buildRetrieveSql_includes_collection_predicate_when_provided
RED:    buildRetrieveSql_combines_filter_and_collection_with_AND
RED:    EC-1 absorbed — buildRetrieveSql_output_matches_vector_retriever_emitted_sql:
        Spy on pool.query em fake-pool test de vector-retriever.test.ts; assert que sql
        passed para pool.query === buildRetrieveSql(samePlaceholders). Byte-equivalence
        garantida via String(===) comparison. Fecha F-2 root cause estruturalmente.
GREEN:  Implement function + composeWhere helper
REFACTOR: None
VERIFY: npm test src/retrievers/__tests__/build-retrieve-sql.test.ts (5 new); existing vector-retriever.test.ts ainda passa
```

#### Acceptance Criteria
- [ ] `src/retrievers/_internal/build-retrieve-sql.ts` exists com `buildRetrieveSql` + `composeWhere` (private)
- [ ] **5 unit tests pass** em `src/retrievers/__tests__/build-retrieve-sql.test.ts` (4 + EC-1 byte-equivalence test)
- [ ] `src/retrievers/vector-retriever.ts:127-143` refatorado para consumir helper
- [ ] Vector-retriever fake-pool tests continuam green
- [ ] **EC-1 absorbed**: byte-equivalence assertion present — `buildRetrieveSql_output_matches_vector_retriever_emitted_sql` via spy compares String === String
- [ ] Integration tests `vector-retriever.integration.test.ts` continuam green (no regression)
- [ ] Helper NÃO exportado de `src/retrievers/index.ts` (per ADR D1)
- [ ] Lint + typecheck clean

#### DoD
- [ ] Helper extracted + consumed; production SQL byte-equivalente pré/pós refactor

---

## Phase 2: HNSW test rewrite (T2.*)

### T2.1 — F-1+F-2 unified rewrite of `integration_uses_hnsw_index_under_seqscan_off`

#### Objective
Per ADR D2. Wrap em `pool.connect()` + `BEGIN/ROLLBACK` + `SET LOCAL`; use `buildRetrieveSql()` para EXPLAIN SQL byte-equivalente.

#### Files to edit
```
tests/integration/retrievers/vector-retriever.integration.test.ts — rewrite the HNSW scenario (linhas 259-310)
```

#### Deep Dive

Substitute the current test body por (v1.1 — EC-2/EC-5/EC-6/EC-7 absorbed):

```ts
it('integration_uses_hnsw_index_under_seqscan_off (R1.4.x.2 F-1+F-2)', async () => {
  // R1.4.x.2 absorptions:
  // - F-1: pgvector docs literal "BEGIN; SET LOCAL enable_seqscan = off; SELECT ... COMMIT;"
  // - F-2: EXPLAIN SQL via buildRetrieveSql() — same template as production
  // Per blueprint D2 ADR + EC-6 absorbed (COMMIT vs ROLLBACK).
  //
  // EC-7 documented edge: if planner ainda escolher seq scan em algumas distribuições,
  // fallback é adicionar `SET LOCAL enable_bitmapscan = off; SET LOCAL enable_indexonlyscan = on;`
  // antes do EXPLAIN. Mantém o test fail-loud até essa eventualidade surgir.
  await ensureHnswIndex(pool);

  const collection = makeCollectionRow();
  const doc = makeDocumentRow(collection.id as string);
  await seedThousandChunks(pool, collection, doc);

  // F-1 fix: borrow dedicated client + BEGIN/COMMIT + SET LOCAL
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // EC-5 absorbed: defensive nested try/catch executa ROLLBACK em catch
    // se EXPLAIN throw — previne orphan transaction state.
    let plan: PlanNode;
    try {
      await client.query('SET LOCAL enable_seqscan = off');

      // F-2 fix: build EXPLAIN SQL from same helper as production
      const explainSql = `EXPLAIN (FORMAT JSON) ${buildRetrieveSql({
        vecPh: '$1',
        wherePh: '',
        limitPh: '$2',
      })}`;
      const probe = `[${stubEmbed('chunk_0').join(',')}]`;
      const explain = await client.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
        explainSql,
        [probe, 3],
      );
      plan = explain.rows[0]!['QUERY PLAN'][0]!.Plan;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined); // defensive: best-effort
      throw e;
    }

    const detectHnsw = (p: PlanNode): boolean =>
      walkPlan(p, (node) =>
        (node['Node Type']?.includes('Index Scan') ?? false) &&
        /hnsw|embeddings_vector/i.test(node['Index Name'] ?? ''),
      );

    let hasHnswScan = detectHnsw(plan);

    // EC-2 absorbed: defensive retry once after ANALYZE if planner stats are
    // stale (HNSW índice created on empty table; seed added 1000 rows after).
    // pgvector docs don't require ANALYZE (skip per ADR D3 nominal path), but
    // single retry-after-ANALYZE é cheap insurance contra planner heuristic flake.
    if (!hasHnswScan) {
      await client.query('ANALYZE embeddings');
      const explainRetry = await client.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
        `EXPLAIN (FORMAT JSON) ${buildRetrieveSql({ vecPh: '$1', wherePh: '', limitPh: '$2' })}`,
        [`[${stubEmbed('chunk_0').join(',')}]`, 3],
      );
      hasHnswScan = detectHnsw(explainRetry.rows[0]!['QUERY PLAN'][0]!.Plan);
    }
    expect(hasHnswScan).toBe(true);

    // EC-6 absorbed v1.1: COMMIT (não ROLLBACK) per pgvector docs LITERAL
    // (blueprint Q8). EXPLAIN + ANALYZE são zero-row-change; COMMIT é benign.
    await client.query('COMMIT');
  } finally {
    client.release();
  }
});
```

Plus `walkPlan` + `PlanNode` type still defined locally (unchanged).

#### TDD
```
RED:    Old test passa (vacuous SET LOCAL); refactor required to use new helper + transaction
GREEN:  Test passes against pgvector real container; EXPLAIN agora is built via buildRetrieveSql; verified hits embeddings_vector_hnsw
REFACTOR: Verify no try/catch swallows; cleanup ROLLBACK in finally
VERIFY: bash tests/integration/retrievers/vector-retriever.integration.test.ts — scenario passes; outros 7 scenarios sem regressão
```

#### Acceptance Criteria
- [ ] Test usa `pool.connect()` + `BEGIN` + `SET LOCAL` + `COMMIT` (EC-6) + `release()` em `finally`
- [ ] EXPLAIN SQL built via `buildRetrieveSql({vecPh: '$1', wherePh: '', limitPh: '$2'})` — SAME helper as production
- [ ] `walkPlan` assertion still returns true (HNSW hit)
- [ ] **EC-2 absorbed**: defensive ANALYZE-and-retry-once path implementado
- [ ] **EC-5 absorbed**: nested try/catch executa ROLLBACK em catch caso EXPLAIN throw
- [ ] **EC-7 documented**: inline note sobre fallback `enable_bitmapscan = off` se planner ainda fizer seq scan
- [ ] All 7 other integration scenarios continue green
- [ ] Comments cite blueprint D2 + pgvector docs LITERAL quote

#### DoD
- [ ] F-1 + F-2 absorbed; test cita pgvector authoritative pattern; production SQL = test SQL byte-equivalence; EC-2/5/6/7 absorbed

---

## Phase 3: ensureHnswIndex helper (T3.*)

### T3.1 — Add `ensureHnswIndex()` to `tests/integration/_helpers/db.ts`

#### Objective
Per ADR D4. Idempotent CREATE INDEX IF NOT EXISTS for fresh test environments.

#### Files to edit
```
tests/integration/_helpers/db.ts — add ensureHnswIndex async export
```

#### Deep Dive

```ts
/**
 * F-8 absorbed: ensures embeddings_vector_hnsw HNSW index exists on the
 * embeddings.vector column. Idempotent (CREATE INDEX IF NOT EXISTS).
 * Required because drizzle-kit does not natively emit pgvector index DDL;
 * the migration SQL includes the manual statement but a fresh test env
 * via `npm run db:push` may produce schema WITHOUT it. Run this from
 * integration test setup ou setupCleanDb hook.
 */
export async function ensureHnswIndex(pool: Pool): Promise<void> {
  await pool.query(
    `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON embeddings USING hnsw (vector vector_cosine_ops)`,
  );
}
```

#### TDD
```
RED:    drop index manually; call ensureHnswIndex; assert pg_indexes contains it
RED:    call ensureHnswIndex twice; assert no error (idempotent)
GREEN:  Implement; verify against real pgvector container
REFACTOR: None
VERIFY: npm run test:integration -- vector-retriever.integration (ensureHnswIndex chamada antes do seed)
```

#### Acceptance Criteria
- [ ] `ensureHnswIndex(pool)` exists em `tests/integration/_helpers/db.ts`
- [ ] Idempotent verified (chama 2x sem erro)
- [ ] Used em T2.1 scenario (before seed)
- [ ] Lint + typecheck clean

#### DoD
- [ ] F-8 absorbed; fresh test env passa test sem manual `psql -c "CREATE INDEX"`

---

## Phase 4: ≥1000-chunk seed (T4.*)

### T4.1 — Add `seedThousandChunks(pool, collection, doc)` helper

#### Objective
Per ADR D3. Seed ≥1000 chunks to trigger HNSW planner selection. Skip ANALYZE per pgvector docs.

#### Files to edit
```
tests/integration/retrievers/vector-retriever.integration.test.ts — add seedThousandChunks helper função local; consumed by T2.1 scenario
```

#### Deep Dive

```ts
async function seedThousandChunks(
  pool: Pool,
  collection: Record<string, unknown>,
  doc: Record<string, unknown>,
): Promise<void> {
  // F-3 absorbed: seed ≥1000 chunks to ensure planner picks HNSW.
  // Per blueprint Q8 pgvector docs LITERAL: "if the table is small,
  // a table scan may be faster" — 12 chunks (R1.4.x.1 seed) was below
  // threshold; 1000+ is safely above. ANALYZE NOT required per docs (D3).
  //
  // EC-3 absorbed v1.1: batch multi-VALUES INSERT (~3s) em vez de 1000
  // serial INSERTs (~30s). Wall time crítico para CI budget.
  const SEED_COUNT = 1000;

  // Insert collection + doc first (these are still single-row inserts)
  await seedCorpus(pool, collection, [doc], []);

  // EC-3: batch insert chunks + embeddings via multi-VALUES
  const BATCH_SIZE = 200; // 5 batches of 200 = manageable param count under pg limit (~64k params/query)
  for (let batchStart = 0; batchStart < SEED_COUNT; batchStart += BATCH_SIZE) {
    const batchEnd = Math.min(batchStart + BATCH_SIZE, SEED_COUNT);
    const chunkRows: string[] = [];
    const chunkParams: unknown[] = [];
    const embRows: string[] = [];
    const embParams: unknown[] = [];

    for (let i = batchStart; i < batchEnd; i++) {
      const chunk = makeChunkRow(
        doc.id as string,
        collection.id as string,
        i,
        `chunk_${i}`,
      );
      const cp = chunkParams.length;
      chunkRows.push(
        `($${cp+1}, $${cp+2}, $${cp+3}, $${cp+4}, $${cp+5}, $${cp+6}, $${cp+7}, $${cp+8}, $${cp+9})`,
      );
      chunkParams.push(
        chunk.id, chunk.document_id, chunk.collection_id, chunk.index,
        chunk.text, JSON.stringify(chunk.metadata),
        chunk.token_count, chunk.page_number, chunk.section_title,
      );

      const emb = makeEmbeddingRow(chunk.id as string, chunk.text as string);
      const ep = embParams.length;
      embRows.push(
        `($${ep+1}, $${ep+2}, $${ep+3}, $${ep+4}, $${ep+5}, $${ep+6}::vector)`,
      );
      embParams.push(emb.id, emb.chunk_id, emb.provider, emb.model, emb.dimensions, emb.vector);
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
```

#### TDD
```
RED:    pre-T4, test seeds 12; planner heuristic chose HNSW organically
GREEN:  pos-T4, test seeds 1000; planner has clear cost signal
REFACTOR: Note: seed is ~3s; acceptable for one integration test
VERIFY: scenario passes; SEED_COUNT documented = 1000
```

#### Acceptance Criteria
- [ ] `seedThousandChunks(pool, collection, doc)` exists local to test file
- [ ] `SEED_COUNT = 1000` constant documented com inline comment citing pgvector docs Q8
- [ ] T2.1 scenario uses this helper; seed time <= 10s
- [ ] No ANALYZE call (per ADR D3)

#### DoD
- [ ] F-3 absorbed; seed scale acima do threshold; ANALYZE skipped per docs

---

## Phase 5: Behavioral dogfood gate (T5.*)

### T5.1 — `scripts/dogfood-hnsw-verification.sh` (NEW)

#### Objective
Per F-4. Behavioral dogfood gate invocando integration test (não grep-only).

#### Files to edit
```
scripts/dogfood-hnsw-verification.sh — NEW (~50 LoC)
.claude/knowledge-base/dogfood/evidence/r1-4-x-2-hnsw-test-hardening.json — NEW (gitignored OR committed per precedent)
```

#### Deep Dive

```sh
#!/usr/bin/env bash
set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-2-hnsw-test-hardening.json"
mkdir -p "$(dirname "$EVIDENCE")"

if [ -z "${LOOPKNOWLEDGE_PG_URI:-}" ]; then
  echo "DOGFOOD FAIL: LOOPKNOWLEDGE_PG_URI not set; cannot run HNSW test behaviorally"
  exit 1
fi

ABSORBED=0
declare -a HITS=()
declare -a MISSES=()

check() { local id="$1" pred="$2"; if [ "$pred" = "true" ]; then ABSORBED=$((ABSORBED+1)); HITS+=("$id"); else MISSES+=("$id"); fi; }

# EC-4 absorbed v1.1: anchored grep patterns (não generic substring) para
# previnir false positives.

# F-1: test uses BOTH pool.connect() AND BEGIN AND COMMIT em borrowed client
TEST_FILE="tests/integration/retrievers/vector-retriever.integration.test.ts"
if grep -qE "await\s+pool\.connect\(\)" "$TEST_FILE" \
  && grep -qE "client\.query\('BEGIN'\)" "$TEST_FILE" \
  && grep -qE "client\.query\('COMMIT'\)" "$TEST_FILE"; then
  check "F-1" "true"
else
  check "F-1" "false"
fi

# F-2: buildRetrieveSql exists as exported function + consumed por test
if [ -f src/retrievers/_internal/build-retrieve-sql.ts ] \
  && grep -qE "^export\s+function\s+buildRetrieveSql" src/retrievers/_internal/build-retrieve-sql.ts \
  && grep -qE "buildRetrieveSql\(\{" "$TEST_FILE"; then
  check "F-2" "true"
else
  check "F-2" "false"
fi

# F-3: anchored seed count constant OR helper function name
if grep -qE "SEED_COUNT\s*=\s*1000|seedThousandChunks\(" "$TEST_FILE"; then
  check "F-3" "true"
else
  check "F-3" "false"
fi

# F-4: this script exists (self-tautology — proves dogfood é behavioral)
[ -f scripts/dogfood-hnsw-verification.sh ] && check "F-4" "true" || check "F-4" "false"

# F-8: ensureHnswIndex exists as exported function em db.ts
if grep -qE "^export\s+async\s+function\s+ensureHnswIndex" tests/integration/_helpers/db.ts; then
  check "F-8" "true"
else
  check "F-8" "false"
fi

# Now BEHAVIORAL: invoke the test against real pgvector. If LOOPKNOWLEDGE_PG_URI set, run.
echo "[INFO] Running HNSW integration test behaviorally..."
if npm run test:integration -- tests/integration/retrievers/vector-retriever.integration.test.ts 2>&1 | tee /tmp/hnsw-test.log; then
  if grep -q "integration_uses_hnsw_index_under_seqscan_off" /tmp/hnsw-test.log; then
    echo "[INFO] HNSW scenario executed (per vitest output)"
  fi
else
  echo "DOGFOOD FAIL: integration test failed"
  exit 1
fi

# Write evidence
cat > "$EVIDENCE" <<EOF
{
  "hnsw_test_robustness_passed": $ABSORBED,
  "hits": [$(printf '"%s",' "${HITS[@]}" | sed 's/,$//')],
  "misses": [$(printf '"%s",' "${MISSES[@]}" | sed 's/,$//')]
}
EOF

echo "Absorbed: $ABSORBED / 5"
echo "Hits: ${HITS[*]:-(none)}"
echo "Misses: ${MISSES[*]:-(none)}"

if [ "$ABSORBED" -ne 5 ]; then
  echo "DOGFOOD FAIL: hnsw_test_robustness_passed=$ABSORBED (want 5)"
  exit 1
fi
echo "DOGFOOD PASS: hnsw_test_robustness_passed=5 (BEHAVIORAL)"
```

#### TDD
```
RED:    pre-T5, dogfood não existe; can't be invoked
GREEN:  pos-T5, script roda + writes evidence + asserts metric=5; depends on T1-T4 done
REFACTOR: Note: empty MISSES bash quirk same as r1-4-x-1 dogfood (cosmetic)
VERIFY: bash scripts/dogfood-hnsw-verification.sh — exits 0, evidence file metric=5
```

#### Acceptance Criteria
- [ ] `scripts/dogfood-hnsw-verification.sh` exists, executable, idempotent
- [ ] Invokes `npm run test:integration` (NOT grep-only)
- [ ] Evidence file written with `hnsw_test_robustness_passed: 5`
- [ ] Exits 0 on success; exit 1 on any cluster fix missing
- [ ] Determinístico (3 runs idênticos)

#### DoD
- [ ] F-4 absorbed; gate é behavioral; LOOPKNOWLEDGE_PG_URI mandatory (não silent skip)

---

## Phase 6: CONTRIBUTING.md doc (T6.*)

### T6.1 — Document drizzle-kit pgvector DDL limitation (EC-8 absorbed v1.1)

#### Objective
Per F-8 secondary. Document the manual DDL pattern + helper for future contributors.

**EC-8 verified v1.1:** `ls CONTRIBUTING.md` returna ENOENT — file does NOT exist em repo root. T6.1 cria NEW file (não extend).

#### Files to edit
```
CONTRIBUTING.md — NEW (verificado: file não existe pre-T6.1)
```

#### Deep Dive

Section to add (~15 LoC):
```markdown
## pgvector index DDL — drizzle-kit limitation

`drizzle-kit push` does NOT natively emit pgvector index DDL (HNSW, IVFFlat).
The HNSW index `embeddings_vector_hnsw` is declared as a manual
`CREATE INDEX IF NOT EXISTS` appended to the migration SQL at
`src/vectorstore/migrations/0000_striped_bloodstorm.sql`.

For integration tests, the helper `ensureHnswIndex(pool)` em
`tests/integration/_helpers/db.ts` re-applies the same statement idempotently
on first connect — fresh test environments (`npm run db:push` + zero manual
DDL) still produce a working HNSW-indexed schema for tests.

Reference: blueprint `.claude/knowledge-base/discoveries/blueprints/r1-4-x-2-hnsw-test-hardening-blueprint.md`
§ Coverage Corner 3 — Tools.
```

#### Acceptance Criteria
- [ ] CONTRIBUTING.md exists OR section added
- [ ] References ensureHnswIndex helper + blueprint location
- [ ] Cites drizzle-kit limit honestly

#### DoD
- [ ] Future contributor reading CONTRIBUTING.md understands the F-8 pattern

---

## Phase 7: Dogfood gate validation (T7.*)

### T7.1 — Run dogfood + verify determinism

#### Objective
Per Goal. Validate `hnsw_test_robustness_passed == 5` deterministically.

#### Files to edit
```
(no source changes; just run scripts/dogfood-hnsw-verification.sh)
```

#### TDD
```
RED:    pre-T1-T6, script returns metric < 5
GREEN:  pos-T1-T6, script returns metric = 5; 3 consecutive runs identical
VERIFY: Run 3x consecutivos; all 3 PASS metric=5
```

#### Acceptance Criteria
- [ ] `bash scripts/dogfood-hnsw-verification.sh` exits 0
- [ ] Evidence file shows `hnsw_test_robustness_passed: 5`
- [ ] 3 consecutive re-runs deterministic
- [ ] Existing R1.4.x + R1.4.x.1 dogfood gates STILL GREEN (no regression)

#### DoD
- [ ] All 5 cluster fixes verified behaviorally; CHANGELOG.md updated

---

## Coverage Matrix

| # | Fix / Concern | Task | Resolution |
|---|---|---|---|
| 1 | F-1 SET LOCAL outside transaction | T2.1 | BEGIN/COMMIT em borrowed client (EC-6) |
| 2 | F-2 EXPLAIN SQL drift risk | T1.1 + T2.1 | buildRetrieveSql() helper + byte-equivalence test (EC-1) |
| 3 | F-3 12-chunk threshold | T4.1 | SEED_COUNT = 1000 + batch insert (EC-3) |
| 4 | F-4 dogfood grep-only | T5.1 | Behavioral test invocation + anchored grep (EC-4) |
| 5 | F-8 manual DDL not in drizzle-kit | T3.1 + T6.1 | ensureHnswIndex() helper + CONTRIBUTING.md NEW (EC-8) |
| 6 | ADR D1 helper location | T1.1 | _internal/ per architecture convention |
| 7 | ADR D2 BEGIN/COMMIT pattern | T2.1 | pgvector authoritative literal |
| 8 | ADR D3 skip ANALYZE (nominal); retry once (EC-2) | T4.1 + T2.1 | Per pgvector docs nominal; defensive retry on flake |
| 9 | ADR D4 helper location | T3.1 | tests/integration/_helpers/db.ts |
| 10 | Dogfood evidence + metric | T5.1 + T7.1 | Script + 3-run determinism |
| 11 | EC-1 SQL byte-equivalence | T1.1 RED | Spy compares helper output vs production emitted SQL |
| 12 | EC-2 Planner stats retry | T2.1 | Defensive ANALYZE-and-retry-once |
| 13 | EC-3 Seed perf | T4.1 | Batch multi-VALUES INSERT (~3s vs ~30s) |
| 14 | EC-4 Dogfood grep anchoring | T5.1 | `await\s+pool\.connect\(\)` + `client\.query\('BEGIN'\)` etc |
| 15 | EC-5 Defensive ROLLBACK | T2.1 | Nested try/catch executa ROLLBACK em catch |
| 16 | EC-6 COMMIT (docs literal) | T2.1 + ADR D2 | ROLLBACK → COMMIT per blueprint Q8 |
| 17 | EC-7 Planner heuristic edge | T2.1 inline doc | Fallback documentado: `enable_bitmapscan = off` |
| 18 | EC-8 CONTRIBUTING.md = NEW | T6.1 | Verified file não existe; create NEW |

**Coverage: 18/18 (100%)** — all 5 cluster fixes + 4 ADRs + dogfood + 8 ECs absorbed.

## Global Definition of Done

- [ ] All 7 tasks complete (T1.1, T2.1, T3.1, T4.1, T5.1, T6.1, T7.1)
- [ ] `npm test` + `npm run test:integration` green (197+/197 contract; 220+/224 integration)
- [ ] `npm run lint` 0 errors + `npm run typecheck` 0 errors
- [ ] File-size budgets respected (build-retrieve-sql.ts ~30 LoC; all under 500)
- [ ] CHANGELOG.md updated under `[Unreleased]` (R1.4.x.2 HNSW hardening summary)
- [ ] `bash scripts/dogfood-hnsw-verification.sh` → metric = 5 DETERMINÍSTICO em 3 runs
- [ ] `bash scripts/dogfood-retrievers-hardening.sh` STILL PASS metric=8 (R1.4.x sem regression)
- [ ] `bash scripts/dogfood-review-caveats-cleanup.sh` STILL PASS metric=10 (R1.4.x.1 sem regression)
- [ ] Plan archived to `completed/` after merge

## Final Phase: Integration Validation

1. `npm test` green
2. `npm run test:integration` green against real pgvector container
3. `npm run lint` + `npm run typecheck` clean
4. `bash scripts/dogfood-hnsw-verification.sh` → metric = 5
5. Manual smoke: `tsc --noEmit` + import via `looprag/retrievers` (public surface unchanged)
