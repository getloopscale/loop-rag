# Plan: R4.1.2 — `r4-api-collections-pg` — Postgres-backed Collections Repository

> **Version 1.1** — DIP swap: substitui `InMemoryCollectionsRepository` por `PostgresCollectionsRepository` (Drizzle contra schema R0.2 `collections` table já existente em `packages/rag/src/vectorstore/schema.ts`). Pool Postgres injetado em `createApp({pool})` via DIP. Handler `packages/api/src/server/handlers/collections.ts` REUSE sem mudança (interface `CollectionsRepository` já abstrai os 5 métodos). Slice-mínimo shape preserved no contract HTTP; extra DB columns (description, is_default, context_aware, metadata_schema, limits, updated_at) recebem defaults safe. Próximo na sequência R4.1.x da [`packages/api/ROADMAP.md`](../../../packages/api/ROADMAP.md).
>
> **v1.1 (2026-06-05)** — Auto-absorbed 4 MUST FIX from `.claude/knowledge-base/reviews/r4-api-collections-pg-edge-cases-2026-06-05.md` via `inject_must_fix.py`. Critical fixes: **EC-1** (D5 + T1.2 — column `metadata` vs `metadata_schema` distinct in schema; plan was collapsing wrong → data corruption avoided); **EC-2** (D9 + T1.2 — synthetic name reverse must be deterministic `unnamed-${id.slice(-8)}` exact match, not prefix-based, to avoid colliding with legitimate `unnamed-foo` names); **EC-3** (T2.1 — `src/server.ts` prod entrypoint must read `THEORAG_PG_URI` env + inject pool; without this, prod silently uses in-memory → data loss); **EC-4** (T1.1 — verify/add `@usetheo/rag/vectorstore` subpath export BEFORE T1.2 implements PostgresRepo). All 4 listed in `## Absorbed MUST-FIX items` section at the end with exact fix instructions.

## Goal

> "Enable `@usetheo/rag-api` `/v1/collections` CRUD to persist contra real Postgres pgvector via DIP-injected pool, measured by `pnpm --filter @usetheo/rag-api test:integration` returning 9/9 GREEN (8 CRUD scenarios mirror contract + 1 `persistence_roundtrip_pg` que faz `POST /v1/collections` HTTP → `SELECT * FROM collections WHERE id = $1` via raw pool query → asserta row presente)."

## Context

`packages/api/` shipou v0.0.0-rc.9 com R4.1.1 (`POST/GET/PATCH/DELETE /v1/collections`) sobre `InMemoryCollectionsRepository` (in-process `Map`). Próximo passo do ROADMAP: substituir o `Map` por persistência real via Drizzle contra `packages/rag/src/vectorstore/schema.ts:collections` table (schema R0.2, já em produção desde rc.1). DIP boundary já existe (interface `CollectionsRepository` com 5 métodos abstraídos); este slice troca a implementação por trás sem tocar o handler.

Project rules consulted (Step 0 mandatory):
- `architecture.md` — DIP nas fronteiras (lib/HTTP-API/persistência) — guia D1 (onde mora repo Postgres) + D2 (pool injetado no top, não acessado direto pelo handler)
- `testing.md` — pirâmide unit/integration/E2E + Test Pairing Convention — guia testes unit (fake-pool) dentro do TDD block de T1.2, integration tests against real Postgres em T3, e E2E via dogfood scenario em T4
- `cycle-dogfood-run.md` — anchor scenario evolution: s001 ganha novo sub-case que valida persistência roundtrip
- `cycle-plan.md` + `plan-confidence-golden-rule.md` — formato deste documento + coverage matrix 100%

Zero `*-patterns` skills disponíveis (`ls .claude/skills/ | grep -- '-patterns$'` → empty).

Phase D skipped (per `.claude/rules/cycle-discover.md` § "When to skip Phase 0"): slice é mechanical DIP swap behind existing interface; brief enumerou 8 decisões já mapeadas; refs internal já enumeradas (schema R0.2 + db.ts helpers + handler atual). Registrado em `## Accepted Risks` abaixo.

Discovery realizou-se inline antes deste plan, capturando 2 conflitos schema ↔ slice-mínimo não óbvios:
1. `collections.name` é `notNull().unique()` no Drizzle schema, mas slice-mínimo aceita `name: null` (4 contract tests cobrem) e duplicates (cuid2 IDs únicos resolvem). → ADR D9 novo
2. `packages/api` tem zero Drizzle deps; precisa adicionar `drizzle-orm` + `pg` + `@types/pg`. → ADR D10 novo

## Objective

Cada checkbox abaixo deve estar tickado AND a métrica do Goal observada para o plan estar 100% complete:

- [ ] `PostgresCollectionsRepository` implementa todos os 5 métodos da interface `CollectionsRepository` (`create`, `get`, `list`, `update`, `delete`)
- [ ] `CreateAppOptions.pool?: Pool` adicionado (opcional — fallback in-memory quando ausente)
- [ ] `createApp({pool})` instancia `PostgresCollectionsRepository` quando pool presente; `InMemoryCollectionsRepository` quando ausente (preserva contract tests sem Postgres)
- [ ] Handler `packages/api/src/server/handlers/collections.ts` NÃO modificado (DIP boundary já correto)
- [ ] `packages/api/vitest.integration.config.ts` (NEW) + `packages/api/tests/integration/_helpers/db.ts` (NEW, mirror pattern packages/rag) + `packages/api/tests/integration/collections-pg.integration.test.ts` (NEW, 9 scenarios)
- [ ] Dogfood scenario `s001-collection-crud` ganha sub-case `persistence_roundtrip_pg` env-gated por `SLICE_SLUG=r4-api-collections-pg` (não roda para outros slices que não têm pool acessível ao scenario.ts)
- [ ] `packages/api/package.json` ganha `drizzle-orm ^0.45` + `pg ^8.13` (runtime deps) + `@types/pg ^8.11` (devDep) + script `test:integration` em scripts
- [ ] CHANGELOG `[Unreleased] § Added` ganha entrada R4.1.2 close-out
- [ ] `packages/api/ROADMAP.md` R4.1.2 status `Bloqueador: nenhum` → "Done v0.0.0-rc.10 (date)"; tabela "Gates por fatia" coluna "Dogfood executado?" para r4-api-collections-pg vira ✓ Sim

## ADRs

### D1 — `PostgresCollectionsRepository` mora em `packages/api/src/server/store/` (sibling do in-memory)

**Decision:** Novo arquivo `collections-store-pg.ts` em `packages/api/src/server/store/`, sibling de `collections-store.ts` (in-memory). Ambos coexistem; CreateAppOptions decide qual instanciar.

**Rationale:** É HTTP-API concern (persistência da camada REST), não lib concern. `@usetheo/rag` lib é stateless por design — não importa drizzle-orm. Co-localizar com `collections-store.ts` (in-memory sibling) honra SRP por módulo e mantém DIP boundary visível: interface no in-memory file, dois impls lado-a-lado.

**Alternatives considered:** (a) mover repo para `packages/rag/` — viola architectural boundary; rag é lib, não HTTP server. (b) novo package `@usetheo/rag-api-store-pg` — over-engineering YAGNI; 1 impl não justifica package separado. (c) sub-dir `packages/api/src/server/store/pg/` — premature scaffold quando só há 1 file pg.

**Consequences:** `packages/api/src/server/store/` cresce de 1 file (`collections-store.ts`) para 2 (`collections-store.ts` + `collections-store-pg.ts`). Architecture rules `architecture.md` honored — internal layer hygiene preserved.

### D2 — `CreateAppOptions.pool` é OPCIONAL com fallback in-memory

**Decision:** `CreateAppOptions.pool?: Pool` (importado de `pg`). Quando presente, `createApp` instancia `PostgresCollectionsRepository`. Quando ausente, instancia `InMemoryCollectionsRepository` (comportamento atual preservado).

**Rationale:** Preserva slice-mínimo dev story sem Postgres (dev local fresh, contract tests sem container). CI/prod injeta pool explicitamente. Contract tests existentes (14/14) continuam GREEN sem mudança — eles instanciam `createApp()` sem args, pegam in-memory fallback. Princípio KISS — sem env-var detection ou config files.

**Alternatives considered:** (a) pool OBRIGATÓRIO — quebra contract tests + slice-mínimo dev story. (b) auto-detect via `THEORAG_PG_URI` env — viola explicit-over-implicit (DIP); operator deve injetar conscientemente. (c) factory dúpla `createAppInMemory()`/`createAppPg()` — viola SRP de createApp + duplica setup.

**Consequences:** Single decision point (`createApp(options)`) escolhe persistência via presence de `options.pool`. Test isolation explícita (cada `createApp` boot cria fresh repo). Operator é dono do pool lifecycle (per D4).

### D3 — Migration story: REUSE `pnpm --filter @usetheo/rag db:push` (drizzle-kit) já provado

**Decision:** Nenhuma nova ferramenta de migration. Setup local: `docker compose up -d pgvector` → `psql $THEORAG_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector"` → `pnpm --filter @usetheo/rag db:push`. Script root `db:push` (já existe per CLAUDE.md) propaga o schema. R0.2 já criou as 6 tables (collections incluída).

**Rationale:** `db:push` shipou em rc.1 (R0.2) e funcionou em todos os slices R1.x. Princípio "não reinvente" (Unbreakable Rule 9). Adicionar drizzle migrations files para api seria overhead — schema é compartilhado via lib import.

**Alternatives considered:** (a) drizzle-kit generate + migrations files — over-engineering; schema é estável. (b) raw SQL migrations — quebra single-source-of-truth (Drizzle schema é o SOT). (c) Atlas / Sqitch — fora do ecosystem atual.

**Consequences:** Operator readme deve documentar setup sequence. Pre-flight check no scenario test verifica `SELECT 1` + extension present antes de exercitar repo (per packages/rag `_helpers/db.ts:getPool` pattern).

### D4 — Connection lifecycle: pool EXTERNAL ao createApp; operator owns it

**Decision:** `Pool` é criado fora de `createApp` (em `src/server.ts` para prod entrypoint OR test fixture). `createApp` recebe pool por injeção e usa; NÃO chama `pool.end()`. Lifecycle é responsabilidade do operator (mirror `packages/rag/tests/integration/_helpers/db.ts:closePool` pattern).

**Rationale:** Múltiplas app instances podem compartilhar 1 pool (test parallelism, multi-tenant) — createApp NÃO deve assumir ownership. DIP nas fronteiras (`architecture.md`): adapter recebe dependency, não cria.

**Alternatives considered:** (a) createApp cria pool internamente — fere DIP, dificulta test fixture sharing, pool reconnect difícil. (b) Pool factory passed em vez de Pool — uma camada extra YAGNI. (c) Singleton module-level pool — duplica problema do F-dom-1 (singleton sharing) resolvido em rc.9.

**Consequences:** `src/server.ts` (prod entrypoint) ganha 5 LoC: `new Pool({connectionString: process.env.THEORAG_PG_URI})` + handler de `SIGTERM` chamando `pool.end()`. Test fixture cria pool em `beforeAll`, `pool.end()` em `afterAll`. Documentar em comment.

### D5 — Schema mapping: slice-mínimo Collection shape preserved; extra DB columns recebem defaults safe

**Decision:** PostgresCollectionsRepository SELECT só lê 4 colunas (`id`, `name`, `metadata_schema as metadata`, `created_at`) e mapeia para slice-mínimo `Collection` interface. INSERT explicitamente seta defaults para colunas extras (description=NULL, is_default=false, context_aware=false, metadata_schema={}, limits=*null, limit_exceeded_at=NULL, updated_at=created_at). Slice-mínimo contract HTTP NÃO MUDA — operadores externos continuam vendo `{id, name, metadata, created_at}`.

**Rationale:** KISS + YAGNI. Schema R0.2 modela uso futuro (multi-tenant, limits, descriptions), mas R4.1.2 escopo é apenas DIP swap. Adotar full schema agora quebraria 14 contract tests (esperam 4 fields, receberiam 11). Princípio "não introduza features que não pediram" — fields extras chegam quando R4.1.3+ shippar e os endpoints exigirem.

**Alternatives considered:** (a) Adotar full Drizzle schema — quebra contract tests + premature; consumers não usam ainda. (b) Criar shape intermediária (5-6 fields) — invented complexity. (c) Drizzle table separada `collections_slim` — duplica schema, viola DRY.

**Consequences:** Documentar mapping em comment dentro de PostgresCollectionsRepository — "DB schema é mais rica; este repo expõe slice-mínimo". Próximo slice que precisar dos extra fields (`description`, etc) faz outro PostgresCollectionsRepository OR amplia este via field whitelist explícito.

### D6 — DOGFOOD: s001 ganha sub-case 9 `persistence_roundtrip_pg` env-gated por `SLICE_SLUG=r4-api-collections-pg`

**Decision:** Estender `s001-collection-crud/scenario.ts` com sub-case adicional que faz POST `/v1/collections` HTTP → conecta via `pg.Client` direto (NÃO via createApp, para verificar persistence INDEPENDENT do app layer) → `SELECT id, name FROM collections WHERE id = $1` → asserta row presente. Sub-case skipped quando `process.env.SLICE_SLUG !== 'r4-api-collections-pg'`. Outros slices que não exercitam Postgres não rodam.

**Rationale:** Regression detector valida HTTP behavior preserved (8 sub-cases atuais continuam idênticos em Postgres mode). Sub-case 9 prova explicitamente persistência roundtrip — não dá pra confiar só em status 201, precisa SELECT direto. Env-gating evita pollution de outros slices que rodam dogfood mas não têm pool — slice 9 ficaria DOGFOOD_BLOCKED para R4.1.1 baseline indevidamente.

**Alternatives considered:** (a) novo scenario `s001b-collection-pg-persistence/` separado — fragmenta audit (regression compara same scenario id only; separar diminui sinal). (b) Sub-case sempre rodando — falha em R4.1.1 baseline (sem pool) com DOGFOOD_REGRESSION falso-positivo. (c) Verificar persistência via GET HTTP follow-up (POST→GET) — não prova persistência DB, só pega in-memory roundtrip.

**Consequences:** Scenario s001 cresce de 8 para 9 sub-cases. Plus mantém safety net: regression detector compara same `slice_invoked_from`; r4-api-collections-pg primeiro run vira o baseline.

### D7 — Integration test pattern: vitest.integration NOVO + dogfood sub-case (AMBOS, não OR)

**Decision:** Criar `packages/api/vitest.integration.config.ts` (NEW) PLUS sub-case dogfood (per D6). Integration test é dedicated ao persistence roundtrip exhaustivo (9 scenarios cobrindo 5 métodos do repo); dogfood é o behavioral gate de slice (1 sub-case). Decisão anterior (cycle-dogfood-run sessão) que favoreceu dogfood-only foi para a slice mínima dogfood-run-skill — agora o slice EXIGE SELECT direto, que dogfood via HTTP NÃO exercita.

**Rationale:** Layered testing per `testing.md`: integration tests = repository contract against real DB; dogfood = E2E user-facing flow. Diferentes layers, diferentes lentes. Reusar packages/rag's `_helpers/db.ts` pattern reduz risk (battle-tested há 5+ slices).

**Alternatives considered:** (a) só vitest.integration (sem dogfood) — perde regression detection across slices. (b) só dogfood sub-case (sem vitest.integration) — não exercita repo error paths (unique violation 23505, etc) cleanly. (c) raw integration in dogfood scenario — mistura behavioral E2E com unit-style assertions.

**Consequences:** packages/api passa a ter 3 vitest configs (contract, dogfood, integration). Cada um com gate distinto: `test` (contract, sem deps), `test:dogfood` (dogfood runner), `test:integration` (pgvector required). Add to package.json scripts.

### D8 — Tear-down: TRUNCATE entre tests (mirror packages/rag `setupCleanDb`)

**Decision:** `packages/api/tests/integration/_helpers/db.ts` exporta `setupCleanDb({beforeEach, afterAll})` que invoca `truncateAll()` antes de cada test (TRUNCATE collections RESTART IDENTITY CASCADE) e `closePool()` no afterAll do suite.

**Rationale:** Mirror exato do pattern provado em packages/rag (5+ slices). TRUNCATE é ~50x mais rápido que DROP/CREATE schema. CASCADE garante FK isolation. RESTART IDENTITY não importa para cuid2 IDs mas mantém pattern consistency.

**Alternatives considered:** (a) DROP/CREATE schema entre tests — 50x slower; overhead inadequado. (b) Test transactions (`BEGIN ... ROLLBACK`) — quebra em scenarios que precisam commit (pgvector index updates, listeners). (c) Per-test isolation via schema namespacing — over-engineered.

**Consequences:** Test execution mais rápida que DROP/CREATE. Isolation suficiente para slice mínimo (collections-only). Quando R4.1.3 documents/chunks/embeddings entrarem, truncateAll() expande para cobrir cascade order — pattern provado em packages/rag's helper.

### D9 — Slice-mínimo `name: null` mapeado para synthetic name no INSERT (NOVO — não estava no brief)

**Decision:** Quando POST `/v1/collections` recebe `name: null` (ou body vazio), `PostgresCollectionsRepository.create()` gera synthetic name `unnamed-${id.slice(-8)}` antes do INSERT (schema requer `name NOT NULL`). API response continua retornando `name: null` para preservar slice-mínimo HTTP contract (mapping bidirecional). Internal column tem o synthetic; HTTP shape esconde.

**Rationale:** Schema R0.2 declarou `name notNull().unique()` modelando o produto futuro (UI mostra nomes; multi-tenant precisa enforcement). Slice-mínimo permite `null` para "default unnamed collection" — UX shortcut. Aceitar a divergência é honest: produção será multi-tenant com names; slice é dev-mode bootstrap. Synthetic preserva schema constraint sem quebrar HTTP API.

**Alternatives considered:** (a) Migration drop `notNull` constraint — quebra schema R0.2 lib invariant; outras tabelas (R1.x) podem depender disso. (b) Rejeitar POST sem name — quebra 2 contract tests + slice-mínimo dev story. (c) Generate UUID-based name — colisão astronomicamente improvável mas inelegante.

**Consequences:** Sub-case adicional em integration test verifica synthetic name é INSERTed quando HTTP envia `name: null` (verificar via SELECT). Documentar mapping em PostgresCollectionsRepository jsdoc. Quando R4.1.3 expor `description` field (full schema), revisitar — possivelmente refactor para require explicit name + provide default.

### D10 — Adicionar `drizzle-orm`, `pg`, `@types/pg` ao `packages/api/package.json` (NOVO — não estava no brief)

**Decision:** `packages/api/package.json` ganha 3 dependencies novas:
- `dependencies`: `drizzle-orm ^0.45.0` (mirror packages/rag version), `pg ^8.13.0` (mirror), 
- `devDependencies`: `@types/pg ^8.11.0`

Versions ALINHADAS com packages/rag (mesma versão já em uso há 5+ slices, zero CVE conhecidas per última deps-audit).

**Rationale:** packages/api atualmente tem zero Drizzle/pg deps (verificado: `jq` query returnou vazio). Reusar versions do packages/rag evita drift + duplicate resolution na pnpm workspace. Princípio "não reinvente" — mesma stack.

**Alternatives considered:** (a) versions newer que packages/rag — drift risk + sem motivo; rag funciona. (b) workspace dep `@usetheo/rag` re-exports Drizzle — viola lib statelessness; rag NÃO importa Drizzle como public API. (c) postgres.js em vez de pg — adopt new library YAGNI.

**Consequences:** `pnpm install` atualiza lockfile com 3 new top-level entries (na verdade transitive via packages/rag — pnpm deduplicates). Bundle size impact: zero (lib não bundled; node-side só). `/deps-audit` para este slice valida zero new CVE.

## Dependency Graph

```
T0 (preflight infra) ──┬──► T1 (deps + repo) ──► T2 (createApp wiring) ──► T3 (integration test)
                       │                                                       │
                       │                                                       ▼
                       │                                                  T4 (dogfood scenario)
                       │                                                       │
                       ▼                                                       ▼
                  T5 (CHANGELOG) ◄──────────────────────────────────────── T6 (ROADMAP update)
                                                                               │
                                                                               ▼
                                                          Final Phase: Integration Validation
```

T0 (preflight) bloqueia T1 (deps install precisa de schema present no DB). T1→T2→T3→T4 são sequenciais. T5 + T6 são docs, podem rodar em qualquer ordem após T4. Integration Validation é último.

---

## Phase 0: Preflight infrastructure

### T0.1 — Verificar pgvector container + extension + schema applied

**Objective:** Garantir Postgres + pgvector + tabela `collections` existem antes de qualquer code change.

**Evidence:** Plan ADR D3 (reuse `db:push`); `docker-compose.yaml:14-32` (pgvector v0.5.1 service); `packages/rag/tests/integration/_helpers/db.ts:11-29` (pattern de pre-check).

**Files to edit:** NENHUM (smoke gate only).

**Deep file dependency analysis:** Sequential setup. Order matters: container up → DB accept connections → extension created → schema applied.

**Deep Dives:** N/A — operator runs shell commands.

**Tasks:**
1. `docker compose up -d pgvector` → wait for `pg_isready` healthy
2. `psql $THEORAG_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector"`
3. `pnpm --filter @usetheo/rag run db:push` → verifies `collections` table present
4. Sanity: `psql $THEORAG_PG_URI -c "SELECT count(*) FROM collections"` → returns 0 (or whatever; doesn't matter)

**TDD:**
```
RED:     N/A (infrastructure, not code)
GREEN:   bash sequence above succeeds
VERIFY:  psql $THEORAG_PG_URI -c "\d collections" returns table description with all R0.2 columns
```

**Acceptance Criteria:**
- [ ] `docker compose ps pgvector` shows `Up` + `healthy`
- [ ] `psql $THEORAG_PG_URI -c "SELECT extversion FROM pg_extension WHERE extname='vector'"` returns ≥ 1 row
- [ ] `psql $THEORAG_PG_URI -c "\d collections"` returns table description

**DoD:**
- [ ] Acceptance Criteria all ticked
- [ ] Operator can re-run idempotently (CREATE EXTENSION IF NOT EXISTS; db:push handles existing)

---

## Phase 1: PostgresCollectionsRepository implementation

### T1.1 — Adicionar `drizzle-orm` + `pg` + `@types/pg` a `packages/api/package.json`

**Objective:** Habilitar Drizzle queries em packages/api sem violar Unbreakable Rule 9 (reuse versions).

**Evidence:** ADR D10 — packages/api zero Drizzle deps verificado; packages/rag tem `drizzle-orm ^0.45.0`, `pg ^8.13.0`, `@types/pg` (via @types/node? — verify).

**Files to edit:**
```
packages/api/package.json — add drizzle-orm + pg to dependencies; @types/pg to devDependencies
pnpm-lock.yaml — auto-updated by pnpm install
```

**Deep file dependency analysis:** `package.json` consumed by `pnpm install`. Lockfile shared across workspaces (root + packages/*). pnpm dedupes — Drizzle/pg já está em node_modules via packages/rag; este install só adiciona symlinks lógicos sob packages/api.

**Tasks:**
1. Edit `packages/api/package.json` adding 3 entries (versions = packages/rag values)
2. `pnpm install` to update lockfile

**TDD:**
```
RED:     N/A (deps mgmt, not feature code)
GREEN:   pnpm install completes; pnpm --filter @usetheo/rag-api typecheck still PASS
VERIFY:  jq '.dependencies."drizzle-orm", .dependencies.pg, .devDependencies."@types/pg"' packages/api/package.json
```

**Acceptance Criteria:**
- [ ] `packages/api/package.json` `dependencies` contains `drizzle-orm` (= packages/rag version) and `pg`
- [ ] `packages/api/package.json` `devDependencies` contains `@types/pg`
- [ ] `pnpm install` succeeds; `pnpm-lock.yaml` updated atomically
- [ ] `pnpm --filter @usetheo/rag-api typecheck` still PASS (deps unused yet, but install should not break compile)

**DoD:**
- [ ] T1.1 Acceptance Criteria all ticked
- [ ] Pass: `pnpm --filter @usetheo/rag-api typecheck`

### T1.2 — `PostgresCollectionsRepository` impl (~150 LoC)

**Objective:** Implementação dos 5 métodos da interface `CollectionsRepository` via Drizzle queries contra `packages/rag/src/vectorstore/schema.ts:collections`.

**Evidence:** Interface contract at `packages/api/src/server/store/collections-store.ts:33-44` (5 métodos); schema at `packages/rag/src/vectorstore/schema.ts` (collections table). ADRs D1 (file location), D5 (slice-mínimo mapping), D9 (synthetic name).

**Files to edit:**
```
packages/api/src/server/store/collections-store-pg.ts — (NEW) PostgresCollectionsRepository impl
packages/api/src/server/store/collections-store-pg.test.ts — (NEW) unit tests com fake-pool
```

**Deep file dependency analysis:**
- Imports: `drizzle-orm/node-postgres` (drizzle factory), `pg` (Pool type), `@usetheo/rag/vectorstore/schema` (collections table) via workspace import OR direct file path (`packages/rag/src/vectorstore/schema.ts`)
- Exports: `createPostgresCollectionsRepository(pool: Pool): CollectionsRepository`
- Consumed by: `createApp` (T2.x) when pool present
- IMPORTANT: schema é importado DIRETO do file (`packages/rag/src/vectorstore/schema.ts`); workspace `@usetheo/rag` package.json não exporta `/vectorstore` subpath atualmente — verify e adicionar export se necessário

**Deep Dives:**
- **Drizzle query patterns** (mirror packages/rag style):
  - `create`: `db.insert(collections).values({id, name: name ?? `unnamed-${id.slice(-8)}`, ...defaults}).returning()`
  - `get`: `db.select().from(collections).where(eq(collections.id, id)).limit(1)`
  - `list`: `db.select().from(collections).orderBy(asc(collections.created_at))`
  - `update`: `db.update(collections).set({name, metadata_schema, updated_at: new Date()}).where(eq(collections.id, id)).returning()`
  - `delete`: `db.delete(collections).where(eq(collections.id, id)).returning({id: collections.id})` — array length determines success
- **Row → slice-mínimo mapping** (per D5):
  ```ts
  function mapRow(row: typeof collections.$inferSelect): Collection {
    return {
      id: row.id,
      name: row.name.startsWith('unnamed-') ? null : row.name, // reverse D9 synthetic
      metadata: (row.metadata_schema as Record<string, unknown>) ?? {},
      created_at: row.created_at.toISOString(),
    };
  }
  ```
- **Error handling**: PG errors propagam direto (let caller decide). NÃO try/catch genérico que esconde; só try/catch para `update`/`delete` para retornar `undefined`/`false` quando row not found vs throw.
- **Edge case**: `name: null` POST → synthetic INSERT → SELECT returns `unnamed-XXXXXXXX` → mapRow reverses to `null`. Verifies bidirectional. Tested explicitly within T1.2 TDD block.

**Tasks:**
1. Create `collections-store-pg.ts` with `createPostgresCollectionsRepository(pool)` factory
2. Implement 5 methods using Drizzle query builder
3. Implement `mapRow` helper for bidirectional shape mapping
4. Add JSDoc explaining D5 + D9 mappings inline
5. Verify schema import path resolves (add `@usetheo/rag/vectorstore` subpath export to packages/rag/package.json if needed)

**TDD:**
```
RED:     test_create_inserts_row_and_returns_slice_minimo_shape (unit test with fake-pool stub)
RED:     test_create_with_null_name_inserts_synthetic_and_reverses_in_mapping
RED:     test_get_returns_undefined_for_unknown_id
RED:     test_list_returns_rows_in_created_at_asc_order
RED:     test_update_returns_undefined_for_unknown_id
RED:     test_update_partial_preserves_untouched_fields
RED:     test_delete_returns_true_on_success_false_on_unknown
GREEN:   Implement collections-store-pg.ts; all 7 tests PASS
REFACTOR: Extract _mapRow + _generateSyntheticName helpers; tests stay green
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api exec vitest run --config vitest.contract.config.ts
```

**Acceptance Criteria:**
- [ ] `collections-store-pg.ts` exists; exports `createPostgresCollectionsRepository`
- [ ] All 5 interface methods implemented (`create`, `get`, `list`, `update`, `delete`)
- [ ] Unit tests (7+ via fake-pool) all PASS
- [ ] File ≤ 200 LoC (well under 500 LoC budget per `architecture.md`)
- [ ] JSDoc references ADR D5 (slice-mínimo mapping) + D9 (synthetic name)
- [ ] Pass: complexity — every function ≤ 20 LoC OR justified
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-api typecheck` exit 0

**DoD:**
- [ ] T1.2 Acceptance Criteria all ticked
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` exit 0
- [ ] Pass: size — file ≤ 500 LoC

---

## Phase 2: `createApp` wiring

### T2.1 — `CreateAppOptions.pool?: Pool` + conditional instantiation

**Objective:** Permitir injeção opcional de pool em `createApp`. Quando presente, usa Postgres repo; quando ausente, fallback in-memory.

**Evidence:** Interface `CreateAppOptions` em `packages/api/src/server/app.ts:18-25` já tem slot pattern para futuras injeções (`readinessProbe?`). ADR D2 (optional, fallback in-memory).

**Files to edit:**
```
packages/api/src/server/app.ts — adicionar pool?: Pool a CreateAppOptions; conditional repository instantiation
packages/api/src/server/app.test.ts — (NEW) unit test verificando wiring
```

**Deep file dependency analysis:**
- `app.ts` consumed by: contract tests (sem pool — fallback in-memory), integration tests (com pool — Postgres), dogfood scenario (sem pool em scenario.ts, mas test agora consumes `process.env` para detectar).
- `Pool` import de `pg` (D10 dep).
- `registerCollectionsRoutes` (segunda assinatura) já aceita `repository?` arg (per `eec8c98`); aqui a chamada passa o repo correto.

**Deep Dives:**
- **Wiring code** (preview, ~10 LoC):
  ```ts
  import type { Pool } from 'pg';
  
  export interface CreateAppOptions {
    readonly pool?: Pool;
    readonly readinessProbe?: () => boolean;
    // ... existing slots
  }
  
  export function createApp(options: CreateAppOptions = {}): OpenAPIHono {
    const app = new OpenAPIHono();
    const repository = options.pool
      ? createPostgresCollectionsRepository(options.pool)
      : createInMemoryCollectionsRepository();
    registerHealthzRoute(app);
    registerCollectionsRoutes(app, repository);
    return app;
  }
  ```
- **Test**: instantiate twice — once without pool (verify in-memory; POST then list returns 1 item), once with pool (verify Postgres; POST then list returns 1 item AND verify via direct SELECT).

**Tasks:**
1. Add `import type { Pool } from 'pg'` + `import { createPostgresCollectionsRepository } from './store/collections-store-pg.js'`
2. Add `pool?: Pool` to `CreateAppOptions`
3. Conditional repository instantiation
4. Pass repository to `registerCollectionsRoutes(app, repository)`
5. Add unit test (without DB — just verifies wiring; no SELECT)

**TDD:**
```
RED:     test_createApp_without_pool_uses_in_memory_repo (instantiate, POST, GET, assert in-memory shape)
RED:     test_createApp_with_pool_constructs_postgres_repo (stub pool; verify no throw; instanceof check)
GREEN:   Wire conditional in app.ts
REFACTOR: Extract _chooseRepository(options) helper if app.ts grows
VERIFY:  pnpm --filter @usetheo/rag-api exec vitest run --config vitest.contract.config.ts (all 14 PASS still)
```

**Acceptance Criteria:**
- [ ] `CreateAppOptions.pool?: Pool` exposed
- [ ] Conditional instantiation logic in `createApp`
- [ ] Existing 14 contract tests PASS unchanged
- [ ] New unit test for wiring (≥ 2 cases) PASS
- [ ] Pass: typecheck

**DoD:**
- [ ] T2.1 Acceptance Criteria all ticked
- [ ] Pass: lint

---

## Phase 3: Integration test (vitest.integration)

### T3.1 — `packages/api/vitest.integration.config.ts` + `_helpers/db.ts` (NEW)

**Objective:** Habilitar vitest integration suite contra real Postgres em packages/api.

**Evidence:** ADR D7 (vitest.integration NEW + dogfood sub-case ambos), D8 (TRUNCATE pattern). Mirror `packages/rag/vitest.integration.config.ts` + `packages/rag/tests/integration/_helpers/db.ts`.

**Files to edit:**
```
packages/api/vitest.integration.config.ts — (NEW) include 'tests/integration/**/*.test.ts', testTimeout 30s, fileParallelism false
packages/api/tests/integration/_helpers/db.ts — (NEW) getPool, truncateAll (collections only), setupCleanDb, closePool — mirror packages/rag pattern
packages/api/tests/integration/_helpers/env.ts — (NEW) describeIntegration via describe.skipIf(!process.env.THEORAG_PG_URI)
packages/api/package.json — add scripts.test:integration
```

**Deep file dependency analysis:**
- Config consumed by `pnpm --filter @usetheo/rag-api exec vitest run --config vitest.integration.config.ts`.
- _helpers/db.ts é direta cópia adaptada de `packages/rag/tests/integration/_helpers/db.ts` — only `truncateAll` simplifies (apenas `TRUNCATE TABLE collections RESTART IDENTITY CASCADE` em vez da lista full do rag).
- _helpers/env.ts define `describeIntegration` exportada para consumers (mirror exato do rag pattern).

**Deep Dives:**
- **vitest.integration.config.ts** (~25 LoC):
  ```ts
  import { defineConfig } from 'vitest/config';
  
  export default defineConfig({
    test: {
      include: ['tests/integration/**/*.test.ts'],
      passWithNoTests: true,
      testTimeout: 30_000,
      hookTimeout: 30_000,
      globals: false,
      fileParallelism: false, // shared DB; cascade race
      coverage: { enabled: false },
    },
  });
  ```
- **_helpers/db.ts** (~80 LoC) — mirror packages/rag exato. Drop HNSW helper (not relevant para collections-only). Keep getPool + truncateAll + setupCleanDb + closePool + requireDbUrl.

**Tasks:**
1. Create vitest.integration.config.ts
2. Create _helpers/env.ts
3. Create _helpers/db.ts (adapted: truncateAll only `TRUNCATE TABLE collections`)
4. Add `"test:integration": "vitest run --config vitest.integration.config.ts"` to packages/api/package.json scripts

**TDD:**
```
RED:     N/A (config + helpers — no behavior to TDD; tested via T3.2)
GREEN:   Files written; pnpm --filter @usetheo/rag-api test:integration runs (with 0 tests, passWithNoTests: true)
VERIFY:  jq '.scripts."test:integration"' packages/api/package.json
```

**Acceptance Criteria:**
- [ ] 3 NEW files created
- [ ] `test:integration` script in package.json
- [ ] Script runs without crash (0 tests is OK at this point — `passWithNoTests: true`)
- [ ] Pass: typecheck

**DoD:**
- [ ] T3.1 Acceptance Criteria all ticked

### T3.2 — `collections-pg.integration.test.ts` — 9 scenarios

**Objective:** Integration test cobrindo todos os 5 métodos do repo + persistence roundtrip.

**Evidence:** Goal SMART do plan ("9/9 GREEN including persistence_roundtrip"). ADR D5 (slice-mínimo mapping), D9 (synthetic name).

**Files to edit:**
```
packages/api/tests/integration/collections-pg.integration.test.ts — (NEW) 9 scenarios mirroring contract + 1 NEW persistence_roundtrip
```

**Deep file dependency analysis:**
- Imports: helpers from `./../_helpers/db.js` + `./../_helpers/env.js`, `createApp` from `../../src/server/app.js`.
- Each test boots `createApp({pool})` (pool from getPool()) — uses real Postgres.
- Pattern: `describeIntegration('PostgresCollectionsRepository', () => { setupCleanDb({beforeEach, afterAll}); it('...')...})`.

**Deep Dives:**
- **9 scenarios** (mirror contract tests + persistence roundtrip):
  1. POST returns 201 with col_* id (mirror contract test 1)
  2. POST echoes name (mirror 2)
  3. Two POSTs return different ids (mirror 3)
  4. POST no body returns 201 (mirror 4)
  5. GET list returns inserted (mirror 5)
  6. GET by_id roundtrip + 404 (mirror 6)
  7. PATCH rename + 404 (mirror 7)
  8. DELETE removes + 404 + idempotent (mirror 8)
  9. **NEW**: `persistence_roundtrip_pg` — POST `/v1/collections` via createApp; THEN raw `pool.query("SELECT id, name FROM collections WHERE id = $1", [body.id])` direto; assert row presente AND `name` matches (handles synthetic case for null name)
- **Synthetic name reverse check** (sub-case dentro do persistence_roundtrip): POST com `name: null` → SELECT returns `unnamed-XXXXXXXX` em DB → assert mapRow logic preserves API contract (`body.name === null`) PLUS DB has synthetic name.

**Tasks:**
1. Create test file with `describeIntegration` block
2. 9 scenarios as outlined
3. Each test isolates via `setupCleanDb` (TRUNCATE before each)

**TDD:**
```
RED:     All 9 tests FAIL initially (no PostgresCollectionsRepository wired yet — T2.1 wires; T1.2 implements)
GREEN:   T1.2 + T2.1 complete → all 9 PASS
REFACTOR: Extract _postCollection / _getCollection helpers if duplication; tests stay green
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration (9 PASS)
```

**Acceptance Criteria:**
- [ ] 9 integration scenarios written
- [ ] All 9 PASS when run with `THEORAG_PG_URI` exported AND Postgres up
- [ ] persistence_roundtrip scenario does raw SELECT (NOT HTTP GET — verifies DB row directly)
- [ ] Synthetic name (D9) test case explicit

**DoD:**
- [ ] T3.2 Acceptance Criteria all ticked
- [ ] Test isolation verified (run twice in a row; both PASS — confirms TRUNCATE works)

---

## Phase 4: Dogfood scenario evolution

### T4.1 — Adicionar 9th sub-case env-gated em s001-collection-crud

**Objective:** dogfood scenario s001 ganha sub-case `persistence_roundtrip_pg` quando `SLICE_SLUG=r4-api-collections-pg`.

**Evidence:** ADR D6 (env-gated sub-case; outros slices não rodam). Existing scenario at `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` (8 sub-cases currently).

**Files to edit:**
```
packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts — adicionar _subCase9_persistenceRoundtripPg + condicional inclusion no array de Promise.all
packages/api/dogfood/scenarios/s001-collection-crud/expected.md — update sub-cases table (8 → 9)
```

**Deep file dependency analysis:**
- scenario.ts default async fn `s001CollectionCrud(ctx)` retorna `ScenarioResult` com `sub_cases: 8 | 9` dependendo do env.
- ctx provê `baseUrl` + `fetch` mas NÃO provê pool — sub-case 9 cria own `pg.Client` ad-hoc via `THEORAG_PG_URI` env.
- `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` é informational (não parsed pelo judge).

**Deep Dives:**
- **Sub-case 9** (~30 LoC):
  ```ts
  async function _subCase9_persistenceRoundtripPg(ctx: ScenarioCtx): Promise<SubCaseResult> {
    if (process.env['SLICE_SLUG'] !== 'r4-api-collections-pg') {
      return { name: 'persistence_roundtrip_pg', passed: true /* skipped — non-applicable slice */ };
    }
    try {
      const created = await (await _postCollection(ctx, { name: 'pg-roundtrip' })).json() as { id?: string };
      if (typeof created.id !== 'string') return { name: 'persistence_roundtrip_pg', passed: false, error: 'POST did not return an id' };
      
      // Direct DB check — no HTTP
      const { Client } = await import('pg');
      const client = new Client({ connectionString: process.env['THEORAG_PG_URI'] });
      await client.connect();
      try {
        const result = await client.query('SELECT id, name FROM collections WHERE id = $1', [created.id]);
        if (result.rowCount === 0) {
          return { name: 'persistence_roundtrip_pg', passed: false, error: `id ${created.id} not found in DB` };
        }
        if (result.rows[0].name !== 'pg-roundtrip') {
          return { name: 'persistence_roundtrip_pg', passed: false, error: `name mismatch: expected pg-roundtrip, got ${result.rows[0].name}` };
        }
        return { name: 'persistence_roundtrip_pg', passed: true };
      } finally {
        await client.end();
      }
    } catch (err) {
      return { name: 'persistence_roundtrip_pg', passed: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  ```
- Update Promise.all array to include subCase9 conditionally OR always include (skipped-as-passed for non-applicable slices)
- Update default export to also set `SLICE_SLUG` from env

**Tasks:**
1. Add `_subCase9_persistenceRoundtripPg` function
2. Include in `subCases` Promise.all
3. Update `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` table from 8 → 9 sub-cases; document env-gated semantics
4. Verify createApp() in runner.ts passes pool when env var present (or update runner.ts T4.x to inject pool — TBD: scenario invokes own HTTP server in runner.ts; need to verify pool wiring)

**TDD:**
```
RED:     N/A (scenario.ts é o test; verificado em integration validation)
VERIFY:  SLICE_SLUG=r4-api-collections-pg pnpm --filter @usetheo/rag-api dogfood-run → DOGFOOD_PASS com 9/9 sub-cases passed
```

**Acceptance Criteria:**
- [ ] Sub-case 9 implemented
- [ ] Sub-case skip-as-passed when `SLICE_SLUG !== 'r4-api-collections-pg'` (não polui outros slices)
- [ ] `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` updated
- [ ] Runner injects pool em createApp (T4.2 below) OR scenario opens own connection

### T4.2 — Runner.ts injeta pool em createApp quando env present

**Objective:** Para o sub-case 9 funcionar, o servidor bootado pelo runner precisa estar usando Postgres repo.

**Evidence:** Runner em `packages/api/dogfood/runner.ts:105` chama `createApp()` sem args atualmente — usa in-memory. Para R4.1.2 dogfood validar persistência, runner DEVE injetar pool.

**Files to edit:**
```
packages/api/dogfood/runner.ts — read THEORAG_PG_URI env; if present + SLICE_SLUG=r4-api-collections-pg, instantiate pool e passar para createApp
```

**Deep file dependency analysis:**
- runner.ts é entrypoint do `pnpm dogfood-run` script
- Atualmente `createApp()` (linha 105) sem args; mudar para `createApp({pool: dbPool})` quando env triggers Postgres mode
- Pool lifecycle: criar antes de boot, `pool.end()` em finally (depois de `server.close()`)

**Tasks:**
1. Conditional pool creation no top do `runDogfood`
2. Pass pool to `createApp({pool})`
3. `pool.end()` em finally block (após `closeServer()`)

**TDD:**
```
RED:     N/A (env-gated; behavioral verification via integration validation)
GREEN:   SLICE_SLUG=r4-api-collections-pg pnpm dogfood-run → runner uses Postgres + sub-case 9 verifies
VERIFY:  Without SLICE_SLUG set, runner uses in-memory (no Postgres connection) — preserves R4.1.1 behavior
```

**Acceptance Criteria:**
- [ ] Conditional pool creation in runner.ts
- [ ] Pool lifecycle managed (created before boot, ended after close)
- [ ] Backwards compat: without SLICE_SLUG=r4-api-collections-pg AND without THEORAG_PG_URI, runner behaves identically to rc.9 (in-memory)

**DoD:**
- [ ] T4.2 Acceptance Criteria all ticked
- [ ] Pass: typecheck, lint
- [ ] runner.ts ≤ 250 LoC (current ~205; adds ~15)

---

## Phase 5: Documentation

### T5.1 — CHANGELOG `[Unreleased] § Added` entry

**Objective:** Per Unbreakable Rule 6, record consumer-visible changes.

**Files to edit:**
```
CHANGELOG.md — entry under [Unreleased] § Added
```

**Tasks:**
1. Add entry describing: Postgres-backed collections repo + DIP injection + 9th dogfood sub-case + new integration test config

### T5.2 — `packages/api/ROADMAP.md` update

**Objective:** Slice R4.1.2 status `Bloqueador: nenhum` → "Done"; Gates table coluna Dogfood column updated.

**Files to edit:**
```
packages/api/ROADMAP.md — R4.1.2 bullet status + Gates table row for r4-api-collections-pg
```

**Tasks:**
1. Update R4.1.2 section: status + commit references
2. Update Gates table row for `r4-api-collections-pg`: Dogfood ✓ + evidence link
3. Bump Header status date

## Coverage Matrix

| # | Requirement / Gap | Task(s) | Resolution |
|---|---|---|---|
| 1 | DIP impl: PostgresCollectionsRepository | T1.2 | New file collections-store-pg.ts implementing interface |
| 2 | CreateAppOptions.pool injection | T2.1 | Optional pool field; conditional instantiation |
| 3 | Handler unchanged (DIP boundary preserved) | T2.1 (verify only) | No edits to collections.ts |
| 4 | Integration test config + helpers | T3.1 | vitest.integration.config.ts + _helpers/db.ts |
| 5 | Integration tests covering all 5 methods + roundtrip | T3.2 | 9-scenario test file |
| 6 | Dogfood evolution (9th sub-case) | T4.1, T4.2 | Env-gated sub-case + runner pool injection |
| 7 | Drizzle/pg deps added | T1.1 | 3 entries in packages/api/package.json |
| 8 | Schema NOT NULL name vs slice null | T1.2 (D9 synthetic) | Bidirectional mapping in mapRow + INSERT |
| 9 | CHANGELOG | T5.1 | [Unreleased] § Added entry |
| 10 | ROADMAP status update | T5.2 | R4.1.2 → Done; Gates table updated |

**Coverage: 10/10 requirements covered (100%)**

## Accepted Risks

**OVERRIDE — Phase D skipped (--depth=none):** auto-derived depth was `full` for confidence band MED-LOW (30/100). User authorized override based on:
- Slice scope is mechanical (DIP swap behind existing interface; 5 method impls)
- Brief enumerated 8 decisions upfront + all internal refs identified
- Phase D would have been theatre — discovery sources are internal; no external prior-art to investigate
- Decisões viraram ADRs D1-D10 diretos neste plano (10 ADRs cobrem o escopo)

**Risk 1 — Synthetic name collision** (D9): `unnamed-${id.slice(-8)}` uses cuid2 suffix (8 chars). Collision astronomicamente improvável (alphabet 36^8 ≈ 2.8 trillion). Aceitar; revisitar se R4.1.3+ alta concorrência fizer collision real.

**Risk 2 — packages/api ganha runtime deps Drizzle/pg** (D10): bundle size impact zero (server-side only); deps já estão em packages/rag (workspace dedup). Aceitar; alternativa (não adicionar) bloqueia o slice.

**Risk 3 — Test isolation requires Postgres up** (D7): integration tests skipped quando `THEORAG_PG_URI` ausente (describe.skipIf). CI deve garantir pgvector container OR aceitar suite skipped (não bloqueia gates). Pattern provado em packages/rag.

**Risk 4 — Dogfood sub-case 9 abre own pg.Client** (D6): scenario.ts contexto não tem pool injetado; conexão direta via env. Edge: connection refused (Postgres down) → sub-case fails com error msg → integration validation catches. Aceitar.

## Global Definition of Done

- [ ] All 5 phases (P0-P5) completed
- [ ] All tests passing: `pnpm -r test` green (workspace contract + dogfood) AND `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` 9/9 PASS
- [ ] Zero type errors: `pnpm --filter @usetheo/rag-api typecheck` exit 0
- [ ] Zero lint warnings: `pnpm --filter @usetheo/rag-api lint` exit 0
- [ ] File-size budget respected: all new files ≤ 500 LoC per `architecture.md`
- [ ] CHANGELOG.md updated under `[Unreleased] § Added` (T5.1)
- [ ] Backward compatibility preserved: contract tests still 14/14 PASS (in-memory fallback); rc.9 dogfood-run (without `SLICE_SLUG`) still PASSes 8/8 sub-cases
- [ ] **Plan-specific criteria:**
  - [ ] `pnpm --filter @usetheo/rag-api test:integration` 9/9 PASS
  - [ ] `SLICE_SLUG=r4-api-collections-pg pnpm --filter @usetheo/rag-api dogfood-run` → DOGFOOD_PASS with 9 sub-cases (8 mirror behavior + 1 persistence_roundtrip_pg)
  - [ ] Evidence file at `.claude/knowledge-base/dogfood/evidence/{date}-r4-api-collections-pg/run.json` with `outcome: pass` and `scenarios[0].sub_cases: 9, passed: 9`
- [ ] **Runtime-metric proof**: evidence file persistido (T4.x scenario writes via runner.ts)
- [ ] **Plan archived**: after `/review` returns `READY_TO_MERGE` AND PR merged, move `.claude/knowledge-base/plans/r4-api-collections-pg-plan.md` to `.claude/knowledge-base/plans/completed/`

## Final Phase: Integration Validation (MANDATORY)

> Runs after P0-P5. Plan NOT done until this chain passes.

### Execution

```bash
# 1. Preconditions (T0)
docker compose up -d pgvector
psql "$THEORAG_PG_URI" -c "CREATE EXTENSION IF NOT EXISTS vector"
pnpm install
pnpm --filter @usetheo/rag run db:push

# 2. Workspace tests (contract + dogfood + rag)
pnpm -r test

# 3. Typecheck + lint
pnpm --filter @usetheo/rag-api typecheck
pnpm --filter @usetheo/rag-api lint

# 4. NEW integration suite
THEORAG_PG_URI="$THEORAG_PG_URI" pnpm --filter @usetheo/rag-api test:integration

# 5. Dogfood end-to-end with SLICE_SLUG (9 sub-cases including persistence_roundtrip_pg)
SLICE_SLUG=r4-api-collections-pg pnpm --filter @usetheo/rag-api dogfood-run

# 6. Verify evidence file written with 9 sub-cases passed
ls .claude/knowledge-base/dogfood/evidence/*-r4-api-collections-pg/run.json
cat .claude/knowledge-base/dogfood/evidence/*-r4-api-collections-pg/run.json | jq '.results[0].sub_cases, .results[0].passed'
```

### Acceptance Criteria

- [ ] All workspace test suites GREEN (contract + dogfood + lib)
- [ ] `test:integration` 9/9 GREEN
- [ ] Typecheck + lint PASS
- [ ] Dogfood end-to-end emits `DOGFOOD_PASS`
- [ ] Evidence file shows `sub_cases: 9, passed: 9`
- [ ] R4.1.1 backwards compat: dogfood without SLICE_SLUG still emits DOGFOOD_PASS 8/8

### If Validation Fails

1. Identify root cause: integration test? scenario sub-case? runner pool wiring?
2. Fix; re-run validation chain
3. Pre-existing issues documented in PR description (NOT blocking)

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): Plan D5 confunde `metadata` (data column) com `metadata_schema` (validation column) — schema tem AMBAS
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.2 (PostgresCollectionsRepository impl) + ADR D5
- **Family:** Format / Boundary
- **Scenario:** Plan ADR D5 + T1.2 Deep Dives propõem mapping `metadata_schema as metadata` (column alias). Validação determinística do schema (`grep "metadata" packages/rag/src/vectorstore/schema.ts`) revela DUAS colunas distintas em `collections` table:
- **Impact:** PostgresCollectionsRepository implementado per plan vai:
- **Suggested fix:** Reescrever D5 + T1.2 Deep Dives substituindo `metadata_schema` por `metadata` em TODAS as referências de query (SELECT, INSERT, UPDATE). Mapping correto: `metadata: row.metadata` (direto, sem alias). `metadata_schema` fica unset (NULL) — endereçado em slice futuro de validation rules.

### EC-2 (auto-absorbed): D9 synthetic name reverse map COLIDE com nomes legítimos `unnamed-XXX`
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.2 (mapRow function) + ADR D9
- **Family:** Format / Input
- **Scenario:** Plan D9 propõe synthetic INSERT `unnamed-${id.slice(-8)}` quando POST envia `name: null`, e reverse no mapRow: `name.startsWith('unnamed-') ? null : name`. Validação determinística (`COLLECTION_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}[a-z0-9]$|^[a-z0-9]$/`) confirma: `unnamed-foo`, `unnamed-bar-baz`, `unnamed-2026-roadmap` são todos nomes LEGÍTIMOS aceitos pela schema name validator.
- **Impact:** Operator cria collection com nome real `unnamed-2026-roadmap` (e.g., projeto sem nome bonito ainda) → POST returns `{name: "unnamed-2026-roadmap"}` ✓ → mas próximo GET retorna `{name: null}` (reverse map vê prefixo `unnamed-` e devolve null) → consumidor pensa que collection ficou sem nome → bug silencioso de truncamento de dado. Data corruption observable pelo consumer.
- **Suggested fix:** Reverse mapping deve ser DETERMINÍSTICO (não baseado em prefix textual). Mudar D9: o synthetic é especificamente `unnamed-${row.id.slice(-8)}`; reverse check exato: `name === 'unnamed-' + row.id.slice(-8) ? null : name`. Só colide se operator escolher EXATAMENTE esse pattern — astronomicamente improvável (cuid2 suffix 8 chars). Atualizar D9 + T1.2 mapRow code + add test sub-case verificando que `unnamed-foo` (não-determinístico) preserva-se como `"unnamed-foo"`.

### EC-3 (auto-absorbed): D2 fallback in-memory faz `src/server.ts` (prod entrypoint) silenciosamente usar Map sem aviso
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.1 (CreateAppOptions.pool wiring)
- **Family:** State / Boundary / Permission
- **Scenario:** Validação determinística do prod entrypoint: `packages/api/src/server.ts:11` chama `createApp()` SEM args. Plan T2.1 adiciona `pool?: Pool` mas NÃO atualiza src/server.ts. Operator faz `pnpm --filter @usetheo/rag-api start` em ambiente prod (com `THEORAG_PG_URI` exportado), espera persistência Postgres, mas `createApp()` sem args cai no fallback in-memory (D2). Dados POST/PATCH se perdem ao restart server. Silencioso — sem warning, sem log.
- **Impact:** **Data loss em prod**. Operator confiando em persistência Postgres tem dados perdidos a cada deploy/restart. Pior: comportamento parece funcionar em testing (rounds de POST→GET dentro mesma sessão funcionam via Map) mas falha em escala.
- **Suggested fix:** Expand T2.1 with sub-step (in-task; no new task header): editar `packages/api/src/server.ts` para ler `THEORAG_PG_URI` env, criar Pool, e passar `createApp({pool})`. Pattern (~10 LoC):

### EC-4 (auto-absorbed): T1.2 schema import path requer `@usetheo/rag/vectorstore` subpath export — plan menciona como "if needed" sem verificar
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.2 (PostgresCollectionsRepository impl)
- **Family:** Boundary / Format
- **Scenario:** Plan T1.2 Deep Dives diz "IMPORTANT: schema é importado DIRETO do file (`packages/rag/src/vectorstore/schema.ts`); workspace `@usetheo/rag` package.json não exporta `/vectorstore` subpath atualmente — verify e adicionar export se necessário". Esta verificação está marcada como possibilidade ("if needed") em vez de pre-req mandatório. Se não adicionado AND import via subpath, T1.2 typecheck falha; se importar via path absoluto file:// quebra ESM resolution + monorepo workspace symbolic linking.
- **Impact:** T1.2 falha typecheck (não compila) OR runtime falha por module not found. Bloqueia todo o slice.
- **Suggested fix:** Promote este check de "if needed" → SUB-STEP mandatório de T1.1 (mesmo file que adiciona deps): verificar `jq '.exports' packages/rag/package.json` — se `./vectorstore` não está exportado, adicionar `"./vectorstore": "./src/vectorstore/schema.ts"` (ou equivalente per existing exports pattern) antes de T1.2 começar. Add to T1.1 Acceptance Criteria.

