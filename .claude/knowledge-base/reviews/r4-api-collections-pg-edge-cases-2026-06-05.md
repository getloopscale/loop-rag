# Edge Case Review — r4-api-collections-pg (implementation plan v1.0)

Date: 2026-06-05
Plan analyzed: `.claude/knowledge-base/plans/r4-api-collections-pg-plan.md` (v1.0)
Tasks analyzed: 14 (T0.1, T1.1, T1.2, T2.1, T3.1, T3.2, T4.1, T4.2, T5.1, T5.2 + Integration Validation)
Edge cases found: 7 (MUST FIX: 4, SHOULD TEST: 1, DOCUMENT: 2, IGNORE: 4)

## MUST FIX

### EC-1: Plan D5 confunde `metadata` (data column) com `metadata_schema` (validation column) — schema tem AMBAS

- **Affected task:** T1.2 (PostgresCollectionsRepository impl) + ADR D5
- **Family:** Format / Boundary
- **Scenario:** Plan ADR D5 + T1.2 Deep Dives propõem mapping `metadata_schema as metadata` (column alias). Validação determinística do schema (`grep "metadata" packages/rag/src/vectorstore/schema.ts`) revela DUAS colunas distintas em `collections` table:
  - `metadata_schema: jsonb('metadata_schema')` (NULLABLE — declared validation rules per R0.1 contract: "metadata SCHEMA")
  - `metadata: jsonb('metadata').notNull().default(sql\`'{}'::jsonb\`)` (NOT NULL com default `{}` — opaque data dict)
  
  São CONCEITUALMENTE DIFERENTES: `metadata_schema` é o JSON Schema que VALIDA o `metadata`; o `metadata` é o payload arbitrário. Plan colapsa o errado: slice-mínimo Collection's `metadata` field é "opaque dict" (= schema's `metadata` column), NÃO validation rules.
- **Impact:** PostgresCollectionsRepository implementado per plan vai:
  - LER `metadata_schema` (validation column) e RETORNAR como `metadata` no API response → consumidores recebem validation rules em vez de data
  - ESCREVER em `metadata_schema` em vez de `metadata` no INSERT → quebra futuro uso de validation
  - SELECT vai retornar `null` (column é NULLABLE) na maioria dos casos → consumidores veem `metadata: null` em vez de `{}`
- **Suggested fix:** Reescrever D5 + T1.2 Deep Dives substituindo `metadata_schema` por `metadata` em TODAS as referências de query (SELECT, INSERT, UPDATE). Mapping correto: `metadata: row.metadata` (direto, sem alias). `metadata_schema` fica unset (NULL) — endereçado em slice futuro de validation rules.

### EC-2: D9 synthetic name reverse map COLIDE com nomes legítimos `unnamed-XXX`

- **Affected task:** T1.2 (mapRow function) + ADR D9
- **Family:** Format / Input
- **Scenario:** Plan D9 propõe synthetic INSERT `unnamed-${id.slice(-8)}` quando POST envia `name: null`, e reverse no mapRow: `name.startsWith('unnamed-') ? null : name`. Validação determinística (`COLLECTION_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}[a-z0-9]$|^[a-z0-9]$/`) confirma: `unnamed-foo`, `unnamed-bar-baz`, `unnamed-2026-roadmap` são todos nomes LEGÍTIMOS aceitos pela schema name validator.
- **Impact:** Operator cria collection com nome real `unnamed-2026-roadmap` (e.g., projeto sem nome bonito ainda) → POST returns `{name: "unnamed-2026-roadmap"}` ✓ → mas próximo GET retorna `{name: null}` (reverse map vê prefixo `unnamed-` e devolve null) → consumidor pensa que collection ficou sem nome → bug silencioso de truncamento de dado. Data corruption observable pelo consumer.
- **Suggested fix:** Reverse mapping deve ser DETERMINÍSTICO (não baseado em prefix textual). Mudar D9: o synthetic é especificamente `unnamed-${row.id.slice(-8)}`; reverse check exato: `name === 'unnamed-' + row.id.slice(-8) ? null : name`. Só colide se operator escolher EXATAMENTE esse pattern — astronomicamente improvável (cuid2 suffix 8 chars). Atualizar D9 + T1.2 mapRow code + add test sub-case verificando que `unnamed-foo` (não-determinístico) preserva-se como `"unnamed-foo"`.

### EC-3: D2 fallback in-memory faz `src/server.ts` (prod entrypoint) silenciosamente usar Map sem aviso

- **Affected task:** T2.1 (CreateAppOptions.pool wiring)
- **Family:** State / Boundary / Permission
- **Scenario:** Validação determinística do prod entrypoint: `packages/api/src/server.ts:11` chama `createApp()` SEM args. Plan T2.1 adiciona `pool?: Pool` mas NÃO atualiza src/server.ts. Operator faz `pnpm --filter @usetheo/rag-api start` em ambiente prod (com `THEORAG_PG_URI` exportado), espera persistência Postgres, mas `createApp()` sem args cai no fallback in-memory (D2). Dados POST/PATCH se perdem ao restart server. Silencioso — sem warning, sem log.
- **Impact:** **Data loss em prod**. Operator confiando em persistência Postgres tem dados perdidos a cada deploy/restart. Pior: comportamento parece funcionar em testing (rounds de POST→GET dentro mesma sessão funcionam via Map) mas falha em escala.
- **Suggested fix:** Adicionar T2.2 (novo) ou expandir T2.1 com sub-step: editar `packages/api/src/server.ts` para ler `THEORAG_PG_URI` env, criar Pool, e passar `createApp({pool})`. Pattern (~10 LoC):
  ```ts
  import { Pool } from 'pg';
  const pgUri = process.env.THEORAG_PG_URI;
  const pool = pgUri ? new Pool({ connectionString: pgUri }) : undefined;
  if (!pool) console.warn('[server] THEORAG_PG_URI not set — using in-memory store (data will not persist)');
  const app = createApp({ pool });
  // SIGTERM handler: if (pool) await pool.end();
  ```
  Operator sem THEORAG_PG_URI vê warning explícito; com env set, Postgres é usado.

### EC-4: T1.2 schema import path requer `@usetheo/rag/vectorstore` subpath export — plan menciona como "if needed" sem verificar

- **Affected task:** T1.2 (PostgresCollectionsRepository impl)
- **Family:** Boundary / Format
- **Scenario:** Plan T1.2 Deep Dives diz "IMPORTANT: schema é importado DIRETO do file (`packages/rag/src/vectorstore/schema.ts`); workspace `@usetheo/rag` package.json não exporta `/vectorstore` subpath atualmente — verify e adicionar export se necessário". Esta verificação está marcada como possibilidade ("if needed") em vez de pre-req mandatório. Se não adicionado AND import via subpath, T1.2 typecheck falha; se importar via path absoluto file:// quebra ESM resolution + monorepo workspace symbolic linking.
- **Impact:** T1.2 falha typecheck (não compila) OR runtime falha por module not found. Bloqueia todo o slice.
- **Suggested fix:** Promote este check de "if needed" → SUB-STEP mandatório de T1.1 (mesmo file que adiciona deps): verificar `jq '.exports' packages/rag/package.json` — se `./vectorstore` não está exportado, adicionar `"./vectorstore": "./src/vectorstore/schema.ts"` (ou equivalente per existing exports pattern) antes de T1.2 começar. Add to T1.1 Acceptance Criteria.

## SHOULD TEST

### EC-5: T3.2 não testa explicitamente `metadata` column NOT NULL constraint contra empty `{}` POST

- **Affected task:** T3.2 (integration tests)
- **Family:** State
- **Scenario:** Schema declara `metadata` como `notNull().default('{}'::jsonb)`. Repo create() per plan envia `metadata ?? {}` (mas após EC-1 fix, mapping é direto). Edge case: se Drizzle insert omitir `metadata` field (relying on DB default) E DB rejeitar (default não aplicado por config), POST falha 500 silencioso. Pattern raro mas possível.
- **Suggested test:** `test_post_with_no_body_satisfies_notnull_metadata_default` em T3.2: POST `/v1/collections` sem body → SELECT direto → assert `metadata` column is `{}` (não NULL); roda contra real DB para validar que default cláusula efetivamente aplica.

## DOCUMENT

### EC-6: Pool / server / evidence write lifecycle ordering em runner.ts T4.2 — sequential by design, mas confirmar

- **Accepted risk:** Validação do runner.ts atual: ordem é `boot → scenarios → closeServer() awaited → writeEvidence (file I/O only, no pool) → process.exit(0)`. Sub-case 9 (T4.1) abre own `pg.Client` em sub-case scope (open + use + close em mesmo `_subCase9` finally). Pool da runner.ts (criado para `createApp({pool})`) deve `pool.end()` APÓS closeServer (não usa pool após scenarios) mas ANTES OR APÓS writeEvidence (writeEvidence não usa pool). Ordem T4.2 deve ser: closeServer → pool.end → writeEvidence (em finally do try outer). Plan T4.2 já implica isso ("pool.end() em finally block (após closeServer())"). Aceitar; T4.2 implementer deve respeitar ordem.

### EC-7: T0.1 operator command `pnpm --filter @usetheo/rag run db:push` — workspace package name matters

- **Accepted risk:** T0.1 explicitamente filtra `@usetheo/rag` (não `@usetheo/rag-api`). Operator que tipa errado (`@usetheo/rag-api db:push`) recebe erro `Command "db:push" not found`. Erro recovery é trivial (typo → fix command). Não merece sub-task. T0.1 já documenta corretamente; aceitar.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 1 (EC-7) | 0 | 0 | 1 |
| T1.1 | 1 (EC-4 cross-ref) | 1 (EC-4) | 0 | 0 |
| T1.2 | 3 (EC-1, EC-2, EC-4 ref) | 2 (EC-1, EC-2) | 0 | 0 |
| T2.1 | 1 (EC-3) | 1 (EC-3) | 0 | 0 |
| T3.2 | 1 (EC-5) | 0 | 1 (EC-5) | 0 |
| T4.2 | 1 (EC-6) | 0 | 0 | 1 |
| (D5 ADR) | EC-1 ref | (covered T1.2) | | |
| (D9 ADR) | EC-2 ref | (covered T1.2) | | |

**Verdict:** PLAN NEEDS ADJUSTMENT

4 MUST FIX bloqueiam `/implement`:
1. **EC-1** (T1.2 + D5) — mapping `metadata` ≠ `metadata_schema`; plan colapsa columns distintas → data corruption
2. **EC-2** (T1.2 + D9) — synthetic name reverse map colide com nomes legítimos `unnamed-XXX` → bug silencioso
3. **EC-3** (T2.1) — `src/server.ts` prod entrypoint silenciosamente usa in-memory → data loss em prod
4. **EC-4** (T1.1) — `@usetheo/rag/vectorstore` subpath export precisa ser verificado/adicionado ANTES de T1.2

Recomendação: bump plan v1.0 → v1.1 absorvendo as 4 MUST FIX. EC-5 (SHOULD TEST) pode entrar como acceptance criterion adicional em T3.2 ou ficar para implementer-discretion. EC-6 + EC-7 (DOCUMENT) ficam só aqui como audit trail.
