# Blueprint: R1.4.x.2 HNSW test hardening

> **Version 1.0 BLUEPRINT_COMPLETE** — Investiga padrões de teste HNSW + connection lifecycle + production SQL extraction baseado em r2r (Python pgvector reference) + prior_art autoritativo (PostgreSQL + pgvector docs). Informa R1.4.x.2 implementation plan absorvendo cluster F-1+F-2+F-3+F-4+F-8 do /review r1-4-x-1-review-caveats-cleanup.

**Slug:** `r1-4-x-2-hnsw-test-hardening`
**Date:** 2026-06-03
**Discovery plan:** `.claude/knowledge-base/discoveries/plans/r1-4-x-2-hnsw-test-hardening-plan.md` v1.1
**Questions answered:** 8/8

## Context

R1.4.x.1 absorveu 10 MAJOR /review caveats. /review subsequente identificou cluster HNSW (1 CRITICAL F-1 + 4 MAJOR F-2/F-3/F-4/F-8) tratado neste discovery via R1.4.x.2 SEED → real plan.

## Objective

Decidir o pattern correto para 5 fixes do R1.4.x.2 implementation plan: (a) connection lifecycle TS para SET LOCAL/SET SESSION; (b) production SQL extraction para reuso production↔test; (c) HNSW seed scale + ANALYZE strategy; (d) behavioral dogfood gate; (e) DDL emission strategy contornar drizzle-kit limit. Sucesso = blueprint Recommendations section fornece UMA proposta concreta por fix, citando r2r OR pgvector/PostgreSQL docs authoritative.

## Coverage Corner 1 — Integration tests

**r2r findings (Q1+Q2):**
- r2r `test_indices.py` é STUB (todo código comentado) — r2r NÃO valida HNSW post-creation em testes. Honest gap per D4.
- r2r conftest é client-driven (HTTP via R2RClient), corpus de 4-5 documents — não address seed-scale para HNSW selection.
- Production HNSW emission via inline f-string em `chunks.py:891-895`.

**prior_art findings (Q8 autoritative):**
- pgvector docs LITERAL: "BEGIN; SET LOCAL enable_seqscan = off; SELECT ... COMMIT;" — pattern correto para encourage planner a escolher HNSW em testes.
- "if the table is small, a table scan may be faster" — confirma F-3 (12 chunks pode trigger seq scan).
- ANALYZE NÃO explicitamente recomendado — R1.4.x.2 pode skipar.

**Test pattern recommendation para R1.4.x.2:**
- Wrap em `BEGIN; SET LOCAL; EXPLAIN; COMMIT;` em borrowed client (`pool.connect()`)
- Seed ≥1000 chunks (lever para HNSW selection)
- Skip ANALYZE (não required per Q8)

**Citation:** `.claude/knowledge-base/references/r2r/py/tests/integration/test_indices.py:1-45`
**Citation:** `.claude/knowledge-base/references/r2r/py/tests/integration/conftest.py:1-195`
**Snapshot:** `snapshots/r1-4-x-2-hnsw-test-hardening/b9027092b71378d604459f37292d4cc418798709dcfa690fe8f8a366657f2384.md` (pgvector)

## Coverage Corner 2 — Dependencies

**r2r findings (Q6):**

Per `r2r/py/pyproject.toml`:

| Dep | Version | Role no test infra |
|---|---|---|
| `asyncpg` | `>=0.29.0,<0.30.0` | Async pg driver — connection pool `acquire()` pattern |
| `psycopg-binary` | `>=3.2.3,<4.0.0` | Sync pg driver (secundário) |
| `sqlalchemy` | `>=2.0.30,<3.0.0` | ORM layer |
| `alembic` | `>=1.13.3,<2.0.0` | Migrations (não usado para HNSW) |
| `pytest` | `>=8.2.0,<9.0.0` | Test runner |
| `pytest-asyncio` | `>=0.23.6,<0.24.0` | Async test support |
| `pytest-dependency` | `>=0.6.0,<0.7.0` | Test ordering |
| `pytest-mock` | `>=3.14.0,<4.0.0` | Mocks |
| `pytest-xdist` | `>=3.6.1,<4.0.0` | Parallel execution |

**R1.4.x.2 dep recommendation:** ZERO new deps. Já temos `pg ^8.13.0` (análogo asyncpg) + vitest (análogo pytest). `pool.connect()` substitui `asyncpg.acquire()`.

**Citation:** `.claude/knowledge-base/references/r2r/py/pyproject.toml`

## Coverage Corner 3 — Tools

**r2r findings (Q5):**
- r2r split emission strategy:
  - **Regular indices (btree, GIN)** via alembic migrations (`migrations/versions/d342e632358a_migrate_to_asyncpg.py:119-147` usa `op.create_index(..., postgresql_using="gin")`)
  - **HNSW indices** AT RUNTIME via API call (`chunks.py:891-911`), NÃO via migrations
  - Razão: alembic's `op.create_index` doesn't natively support pgvector index methods (mesma limitação do drizzle-kit no nosso projeto)

**R1.4.x.2 tool recommendation:**
- Mantém drizzle-kit (não trocar tool por causa de uma feature limit)
- Adicionar `ensureHnswIndex()` helper em `tests/integration/_helpers/db.ts` com idempotent `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON ... USING hnsw (vector vector_cosine_ops)`
- Document drizzle-kit limitation em CONTRIBUTING.md
- F-4 fix: behavioral dogfood gate invoca `npm run test:integration` em vez de grep

**Citation:** `.claude/knowledge-base/references/r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:119-147`
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:891-911`

## Coverage Corner 4 — Techniques

**r2r findings (Q3+Q4):**

### Connection lifecycle (Q4 GOLD)

`SemaphoreConnectionPool` em `base.py:14-50`:

```python
@asynccontextmanager
async def get_connection(self):
    async with self.semaphore:
        async with self.pool.acquire() as conn:
            yield conn
```

E uso em `chunks.py:898-906`:

```python
async with self.connection_manager.pool.get_connection() as conn:
    await conn.execute("SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED")
    await conn.execute(create_index_sql)
```

**TS map direto para F-1 fix:**

```ts
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query('SET LOCAL enable_seqscan = off');
  // EXPLAIN via client.query()
  await client.query('ROLLBACK');
} finally {
  client.release();
}
```

### SQL helper extraction (Q3)

- r2r tem `QueryBuilder` class (`base.py:53+`) para CRUD parametrizado (SELECT/INSERT/UPDATE) — fluent builder
- HNSW retrieval SQL é built INLINE via f-strings em `chunks.py` — não usa QueryBuilder
- r2r NÃO soluciona F-2 (production↔test SQL reuse) — production builds, tests não validam

**R1.4.x.2 technique recommendation:**
- Criar `buildRetrieveSql(vec, opts): { sql, params }` helper próprio (r2r não tem template)
- Production `vector-retriever.ts` consome o helper
- Test consome o MESMO helper para EXPLAIN — garante SQL byte-equivalence

### prior_art autoritative (Q7)

PostgreSQL docs literal:
> "Issuing this outside of a transaction block emits a warning and otherwise has no effect."

**Confirma F-1 root cause.** Recommended pattern: BEGIN/COMMIT wrap OR `SET SESSION` + `RESET` em pool.

**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/base.py:43-47`
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:898-906`
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/base.py:53-66` (QueryBuilder)
**Snapshot:** `snapshots/r1-4-x-2-hnsw-test-hardening/cc2737fa8baaa09f31fdb05282adc913b32e7308ab284d9c319e9734017f46f8.md` (PostgreSQL SET LOCAL)

## Per-project sections

### r2r (Python pgvector reference)

#### Q1 — Production HNSW query emission em chunks.py (EC-1 PIVOTED)

r2r builds HNSW CREATE INDEX DDL inline via Python f-strings em `core/providers/database/chunks.py:891-895`:

```python
create_index_sql = f"""
CREATE INDEX {concurrently_sql} {index_name}
ON {table_name_str}
USING {index_method} ({col_name} {ops}) {self._get_index_options(index_method, index_arguments)};
"""
```

- `IndexMethod` enum (`chunks.py:848`): `IndexMethod.hnsw`, `IndexMethod.ivfflat`, `IndexMethod.auto`
- `auto` defaults to `hnsw` (`chunks.py:875`)
- Index name pattern: `f"ix_{ops}_{index_method}__{col_name}_{time.strftime('%Y%m%d%H%M%S')}"` (`chunks.py:888`) — explicit `hnsw` substring in name; matches our `embeddings_vector_hnsw` convention
- `test_indices.py` é STUB com todo código comentado — r2r NÃO valida HNSW post-creation em testes (honest gap per D4)

**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:840-912`
**Citation:** `.claude/knowledge-base/references/r2r/py/tests/integration/test_indices.py:1-45` (stub)

#### Q2 — r2r test corpus seeding

r2r conftest (`tests/integration/conftest.py`) é **client-driven** (HTTP via `R2RClient`), NÃO direct DB. Test corpus: 4-5 documents max (`test_collection` fixture, lines 124-194). **ZERO ANALYZE patterns**, **ZERO seed-scale for HNSW selection**. r2r tests não respondem à F-3 (12-chunks threshold) — gap per D4.

**Citation:** `.claude/knowledge-base/references/r2r/py/tests/integration/conftest.py:1-195`

#### Q3 — SQL helper extraction pattern (parcial)

r2r tem `QueryBuilder` class em `base.py:53+` para CRUD parametrizado (SELECT/INSERT/UPDATE), MAS:
- HNSW retrieval SQL é built INLINE via f-strings em `chunks.py` (no helper between production and tests)
- r2r não soluciona F-2 (production↔test SQL reuse) — production builds, tests não validam
- Para R1.4.x.2: r2r's QueryBuilder NÃO é template aplicável; melhor fix é `buildRetrieveSql()` próprio helper

**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/base.py:53-66` (QueryBuilder)
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:891-895` (inline f-string)

#### Q4 — Connection lifecycle GOLD pattern (EC-2 PIVOTED)

`SemaphoreConnectionPool` em `base.py:14-50`:

```python
class SemaphoreConnectionPool:
    async def initialize(self):
        self.pool = await asyncpg.create_pool(...)

    @asynccontextmanager
    async def get_connection(self):
        async with self.semaphore:
            async with self.pool.acquire() as conn:
                yield conn
```

E uso em `chunks.py:898-906`:

```python
if concurrently:
    async with self.connection_manager.pool.get_connection() as conn:
        await conn.execute("SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED")
        await conn.execute(create_index_sql)
```

**THIS é o pattern direto para F-1 fix em TS:**

```ts
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query('SET LOCAL enable_seqscan = off');
  // ... EXPLAIN via client.query()
  await client.query('ROLLBACK');
} finally {
  client.release();
}
```

OR (SET SESSION alternative; per Q7 SET SESSION é o padrão recomendado para pooled connections):

```ts
const client = await pool.connect();
try {
  await client.query('SET enable_seqscan = off');
  // ... EXPLAIN via client.query()
} finally {
  await client.query('RESET enable_seqscan');
  client.release();
}
```

**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/base.py:43-47`
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:898-906`

#### Q5 — DDL emission strategy

r2r split:
- **Regular indices (btree, GIN)** emit via **alembic migrations** (`migrations/versions/d342e632358a_migrate_to_asyncpg.py:119-147` usa `op.create_index(..., postgresql_using="gin")`)
- **HNSW indices** emit AT RUNTIME via API call (`chunks.py:891-911`), NOT via migrations
- **Reason:** alembic's `op.create_index` doesn't natively support pgvector index methods (mesma limitação do drizzle-kit)

**R1.4.x.2 implication:** validar se padrão "HNSW criado AT RUNTIME" funciona para nossa arquitetura. Alternative: continuar com manual DDL em migration SQL + apply em test setup helper (F-8 fix).

**Citation:** `.claude/knowledge-base/references/r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:119-147`
**Citation:** `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:891-911`

#### Q6 — r2r postgres/test deps

Per `r2r/py/pyproject.toml`:

| Dep | Version | Role |
|---|---|---|
| `asyncpg` | `>=0.29.0,<0.30.0` | Async pg driver — connection pool acquire pattern |
| `psycopg-binary` | `>=3.2.3,<4.0.0` | Sync pg driver (secundário) |
| `sqlalchemy` | `>=2.0.30,<3.0.0` | ORM layer |
| `alembic` | `>=1.13.3,<2.0.0` | Migrations |
| `pytest` | `>=8.2.0,<9.0.0` | Test runner |
| `pytest-asyncio` | `>=0.23.6,<0.24.0` | Async test support |
| `pytest-dependency` | `>=0.6.0,<0.7.0` | Test ordering |
| `pytest-mock` | `>=3.14.0,<4.0.0` | Mocks |
| `pytest-xdist` | `>=3.6.1,<4.0.0` | Parallel execution |

R1.4.x.2 não precisa novas deps — `pg ^8.13.0` (já no LoopScaleRag) suporta `pool.connect()` análogo a `asyncpg.acquire()`.

**Citation:** `.claude/knowledge-base/references/r2r/py/pyproject.toml`

### prior_art (PostgreSQL + pgvector docs)

#### Q7 — PostgreSQL SET LOCAL semantics (AUTHORITATIVE)

LITERAL QUOTE da `www.postgresql.org/docs/current/sql-set.html`:

> "Issuing this outside of a transaction block emits a warning and otherwise has no effect."

**Confirma F-1 root cause:** SET LOCAL fora de transação = no-op + warning.

Recommended pattern para pooled connections:
- Use `SET SESSION` (or plain `SET`) — persists for session
- Use `RESET <param>` ao retornar conn para pool — previne leak entre consumers
- `SET LOCAL` apenas dentro de explicit BEGIN/COMMIT

**Snapshot:** `.claude/knowledge-base/discoveries/snapshots/r1-4-x-2-hnsw-test-hardening/cc2737fa8baaa09f31fdb05282adc913b32e7308ab284d9c319e9734017f46f8.md`

#### Q8 — pgvector HNSW planner guidance (AUTHORITATIVE)

LITERAL QUOTE da `github.com/pgvector/pgvector`:

> "You can encourage the planner to use an index for a query with: **BEGIN; SET LOCAL enable_seqscan = off; SELECT ... COMMIT;**"

**THIS é o autoritative pattern para F-1 fix.** Combina com r2r connection lifecycle (Q4) para implementação TS.

Adicionais:
- **"if the table is small, a table scan may be faster"** — confirma F-3 (12-chunks pode trigger seq scan organicamente, NÃO porque toggle funcionou)
- Query requirement: `ORDER BY <distance op> ASC + LIMIT` — nossa SQL emit já está correta
- **ANALYZE NÃO explicitamente recomendado** após HNSW create
- `SET hnsw.iterative_scan = strict_order` para filtered queries (future R2.1 consideration)
- Index naming: NOT specified — nossa convention `embeddings_vector_hnsw` é livre

**Snapshot:** `.claude/knowledge-base/discoveries/snapshots/r1-4-x-2-hnsw-test-hardening/b9027092b71378d604459f37292d4cc418798709dcfa690fe8f8a366657f2384.md`

## Cross-cutting Comparison

| Concern | r2r | PostgreSQL/pgvector docs | Recommendation for R1.4.x.2 |
|---|---|---|---|
| **F-1 SET LOCAL outside tx** | Doesn't use SET LOCAL; uses `SET SESSION CHARACTERISTICS` em borrowed conn | Authoritative: `BEGIN; SET LOCAL; SELECT; COMMIT;` OR `SET SESSION` + `RESET` em pool | **Use Q8 pgvector authoritative pattern**: `BEGIN; SET LOCAL enable_seqscan = off; EXPLAIN ...; COMMIT;` em `pool.connect()` client |
| **F-2 SQL reuse** | QueryBuilder for CRUD; inline f-string for HNSW retrieval (NÃO helper) | n/a (docs are about Postgres, not test patterns) | **Build `buildRetrieveSql()` helper** consumed by production + test. r2r doesn't show pattern; we innovate |
| **F-3 row count** | conftest = 4-5 docs (HTTP-driven, irrelevant) | "if table small, seq scan may be faster" | **Seed ≥1000 chunks** + retirar dependência de ANALYZE (docs don't require) |
| **F-4 dogfood gate** | n/a (no analog) | n/a | **Behavioral gate**: invoke `npm run test:integration` from dogfood script (não apenas grep) |
| **F-8 manual DDL** | alembic for regular indices; HNSW at runtime via API | n/a | **Add helper em `tests/integration/_helpers/db.ts`**: idempotent `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON ... USING hnsw` em first connect |
| Connection lifecycle | `SemaphoreConnectionPool.get_connection()` async context manager | RESET após use | **Mirror pattern em TS**: `pool.connect()` + `try/finally release()` |
| HNSW index timing | Runtime (chunks.py:891) | n/a | **Continuar manual DDL em migration** (drizzle-kit limit) MAS apply em test setup |
| EXPLAIN parsing | n/a (não test) | n/a (não tooling) | **Mantém EXPLAIN (FORMAT JSON) walkPlan** — derivado próprio; nenhuma reference contradicting |

## Recommendations (per question)

| # | Question | Concrete proposal |
|---|---|---|
| Q1 | r2r production HNSW emission | R1.4.x.2 mantém manual DDL em migration SQL + idempotent helper em `tests/integration/_helpers/db.ts` |
| Q2 | r2r seed scale | r2r não fornece; **adotar prior_art (Q8): seed ≥1000 chunks** |
| Q3 | SQL helper extraction | Não copiar QueryBuilder; **criar `buildRetrieveSql(vec, params): { sql, params }` helper consumido por production AND test** |
| Q4 | Connection lifecycle | **Mirror r2r `pool.acquire()` em TS**: `const client = await pool.connect(); try { ... } finally { client.release(); }` |
| Q5 | DDL emission strategy | Manual DDL em migration + idempotent CREATE em test setup helper (combine r2r runtime emission insight + nossa drizzle reality) |
| Q6 | Test deps | **Zero new deps**; reuse `pg ^8.13.0` + vitest |
| Q7 | SET LOCAL semantics | **Wrap em BEGIN/COMMIT** OR use SET SESSION + RESET. R1.4.x.2 implementation prefer BEGIN/COMMIT per Q8 authoritative |
| Q8 | pgvector HNSW planner | **Use pgvector docs LITERAL pattern**: `BEGIN; SET LOCAL enable_seqscan = off; EXPLAIN ...; COMMIT;` + seed ≥1000 chunks |

## ADRs (discovery-level decisions)

### D1 — Time budget honored

3h spent (r2r 2h + web 1h). Stayed within budget. EC-3 bumped budget para 4h preventivo mas não foi necessário; questions Q1+Q4 pivoted answered cleanly.

### D4 — Honest gap acknowledgment

r2r DELIBERADAMENTE não testa HNSW post-creation (test_indices.py stub). Não inventamos pattern; documentamos gap honestamente. Prior_art (pgvector docs) supre a substância autoritativa.

### D5 — supavec fallback NÃO activated

Q1+Q4 prior_art (Q7+Q8) forneceram answers concretas e suficientes. Sem necessidade de supavec quick-scan (per D5 trigger condition).

## R1.4.x.2 implementation plan inputs (to be consumed by `/to-plan`)

### Tasks (provisional, refined post-promotion)

- **T1.1** — F-1+F-2+F-3+F-8 unified fix em vector-retriever.integration.test.ts:
  - Extract `buildRetrieveSql(vec, opts): { sql, params }` helper from `src/retrievers/vector-retriever.ts`
  - Refactor test to use `pool.connect()` + `BEGIN` + `SET LOCAL enable_seqscan = off` + EXPLAIN (using extracted helper SQL) + `ROLLBACK` + `finally client.release()`
  - Seed ≥1000 chunks via factory loop
  - Add `ensureHnswIndex()` em `tests/integration/_helpers/db.ts` (idempotent CREATE INDEX IF NOT EXISTS)
- **T2.1** — F-4 behavioral dogfood gate:
  - Update `dogfood-review-caveats-cleanup.sh` (OR new `dogfood-hnsw-verification.sh`) to invoke `npm run test:integration -- vector-retriever.integration` quando `LOOPKNOWLEDGE_PG_URI` set
  - Parse exit code; assert HNSW test passed
- **T3.1** — CONTRIBUTING.md atualization:
  - Document drizzle-kit + manual DDL pattern (F-8 operational note)
  - Reference `tests/integration/_helpers/db.ts` ensureHnswIndex
- **T4.1** — dogfood gate: `hnsw_test_robustness_passed == 5` (F-1+F-2+F-3+F-4+F-8 each verified)

### Dependencies

Zero new — reuse `pg` (já no projeto), vitest.

### Dogfood gate

`hnsw_test_robustness_passed == 5` per fix:
1. F-1 — test code contains `BEGIN/COMMIT` wrap around SET LOCAL
2. F-2 — `buildRetrieveSql` exported + consumed by both production and test
3. F-3 — seed loop count ≥1000
4. F-4 — dogfood script invokes integration test (não grep-only)
5. F-8 — `ensureHnswIndex` helper exists em `db.ts`

## Honest gaps

- **r2r não valida HNSW em testes** — gap documented per D4. R1.4.x.2 vai ALÉM do que r2r faz.
- **pgvector docs NÃO recomendam ANALYZE explicitamente** — R1.4.x.2 implementação NÃO precisa incluir ANALYZE (originalmente planejado em SEED). Seed scale (≥1000) é o lever; ANALYZE opcional.
- **EXPLAIN parsing pattern** é nosso próprio derivation — nenhuma reference fornece template. Recomendação: documentar inline em test JSDoc para futuros maintainers.

## Status

**BLUEPRINT_COMPLETE.** 8/8 questions answered with citations (6 r2r local + 2 prior_art web com snapshots SHA verified). Ready for `/discover-confidence` scoring.
