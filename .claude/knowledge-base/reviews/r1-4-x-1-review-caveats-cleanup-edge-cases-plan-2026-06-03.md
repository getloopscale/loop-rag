# Edge Case Review — r1-4-x-1-review-caveats-cleanup v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-4-x-1-review-caveats-cleanup-plan.md` v1.0
Tasks analisadas: 7 (T1.1, T1.2, T2.1, T3.1, T4.1, T5.1, T6.1) + T7.1 dogfood
Edge cases encontrados: 6 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: T2.1 composeFilter API breaking change não declarado em "NEW public contracts EXTENDED"

- **Task afetada:** T2.1 (ADR D1)
- **Família:** API contract / public surface
- **Cenário:** ADR D1 declara breaking change na assinatura pública de `composeFilter(filter, paramOffset: number)` → `composeFilter(filter, builder: ParamBuilder)`. Plus, ParamBuilder TORNA-SE público (re-exportado em barrel). **Mas a section `## Integration Tests > NEW public contracts EXTENDED` declara `(none)` — viola contracts-and-integration-tests-golden-rule.md** que captura em `plan_contract_extension_undeclared` (cap 49 INVALID em `/plan-confidence`).
- **Impacto:** `/plan-confidence` capa em 49 — INVALID. Slice não passa do gate.
- **Fix sugerido:** Atualizar T2.1 + section "NEW public contracts EXTENDED":
  ```
  | Subpath | Schema location | Why |
  | `@usetheo/rag/retrievers` | `src/retrievers/index.ts` (composeFilter signature change + ParamBuilder NEW export) | F-3+F-10+M-1 absorption — breaking API change per ADR D1 |
  ```
  Plus: section "Existing contracts consumed" deve documentar que R1.5/R2.1 ainda não consumiram (impacto consumer count = 0 externamente).

### EC-2: T2.1 breaking change não tem migration guide para R1.5+

- **Task afetada:** T2.1 (ADR D1)
- **Família:** Forward compatibility
- **Cenário:** R1.5 SEED + R2.1 SEED ambos planejam consumir composeFilter (ADR D1 R1.4.x do plano archived menciona "R1.5 pipeline orchestrator + R2.1 hybrid will both want the composer"). Breaking change agora significa que esses planos SEED precisam ser atualizados antes de promotion to real plan, OU os consumers vão escrever código com a API errada.
- **Impacto:** R1.5/R2.1 SEED stubs ficam stale; quando promovidos, referem-se a uma API que não existe mais. Drift silencioso.
- **Fix sugerido:** Adicionar passo final no Phase 6 (T6.1 ou novo T6.2):
  ```
  T6.2 — Update R1.5 + R2.1 SEED stubs to reference new composeFilter API
  - .claude/knowledge-base/plans/r1-5-pipeline-orchestrator-seed-plan.md: add note "R1.4.x.1 breaking change — composeFilter now takes ParamBuilder"
  - .claude/knowledge-base/plans/r2-1-hybrid-retrieval-seed-plan.md: same note
  ```
  Ou registrar como DOCUMENT EC (aceito que R1.5/R2.1 promoter vai atualizar quando promotion happen).

## SHOULD TEST

### EC-3: T2.1 vector-retriever.test.ts fake-pool tests podem quebrar com nova SQL emit

- **Task afetada:** T2.1
- **Teste sugerido:** Antes de refactor, snapshot exact SQL emitted pelos fake-pool tests (19 tests em vector-retriever.test.ts). Após refactor, garantir que SQL emit é EXATAMENTE equivalente — não apenas semanticamente. Por exemplo: posições de $1, $2, $3 placeholders devem ser idênticas para queries com filtro vs sem filtro vs com collection.
  Adicionar test: `composeFilter_with_ParamBuilder_produces_identical_SQL_to_legacy_paramOffset`. Comparação byte-a-byte da string SQL.

### EC-4: T5.1 SET LOCAL enable_seqscan=off pode passar mesmo sem HNSW se Postgres usa outro index strategy

- **Task afetada:** T5.1 (F-9)
- **Teste sugerido:** `enable_seqscan = off` força planner a NÃO usar seq scan mas pode escolher Index Scan via outra index (e.g., btree em chunks.id se top_k = small). Para garantir HNSW é usado, fazer query EXPLAIN ANALYZE e parsear plano:
  ```ts
  const result = await pool.query('EXPLAIN (FORMAT JSON) ' + sql, params);
  const plan = result.rows[0]['QUERY PLAN'][0].Plan;
  // Walk plan tree procurando por "Index Scan" with index name like '%hnsw%'
  expect(plan).toMatchObject({ /* node containing HNSW reference */ });
  ```
  Mais robusto que apenas "no error".

## DOCUMENT

### EC-5: T4.1 dogfood-evidence.ts docstring rewrite — verificar que linkage ao bash script é claro

- **Risco aceito:** Após delete das 3 funções + rewrite docstring, o helper file fica com apenas `recordScenarioPass` + módulo-level PATH constant. Adicionar nota DOCUMENT em T4.1 garantindo que docstring explicitamente referenc ie `scripts/dogfood-retrievers-hardening.sh` como o computer/asserter do metric (não a vitest aggregator).

### EC-6: T6.1 CHANGELOG entries — verificar idempotência (se já existem entries similares)

- **Risco aceito:** F-8 entry estende existing CHANGELOG entry. Verificar que nova prosa NÃO duplica conteúdo já presente. Sub-task pre-write: `grep -c "jsonb_typeof" CHANGELOG.md` para contar occurrences atuais; se > 0, append vs replace decision.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T1.1 (F-2 spy test) | 0 | 0 | 0 | 0 |
| T1.2 (F-11 delete env-set) | 0 | 0 | 0 | 0 |
| T2.1 (F-3+F-10+M-1 ParamBuilder) | 3 | 2 (EC-1, EC-2) | 1 (EC-3) | 0 |
| T3.1 (F-4 c. alias JSDoc) | 0 | 0 | 0 | 0 |
| T4.1 (F-5+F-6 dead exports) | 1 | 0 | 0 | 1 (EC-5) |
| T5.1 (F-9 HNSW test) | 1 | 0 | 1 (EC-4) | 0 |
| T6.1 (F-7+F-8 CHANGELOG) | 1 | 0 | 0 | 1 (EC-6) |

**Veredicto:** PLANO PRECISA DE AJUSTE (2 MUST FIX bloqueiam plan-confidence)

### Notas operacionais

- **EC-1 (NEW public contracts EXTENDED)** é hard cap — sem o fix, plan-confidence cap em 49 INVALID. Trivial de absorber: 2 linhas na tabela existente.
- **EC-2 (R1.5/R2.1 SEED stubs update)** pode ser MUST FIX se queremos manter SEEDs alinhados, OU DOCUMENT se aceitamos drift até promotion. Recomendação: incluir como T6.2 sub-task (1 commit pequeno).
- **EC-3 (SQL snapshot test)** é proteção contra refactor regression; ~5 linhas de teste extra.
- **EC-4 (EXPLAIN ANALYZE)** torna F-9 test substancialmente mais rigoroso. Recomendado.
- **EC-5 + EC-6** são pre-write checks; viram comments inline no plan.

Após absorber os 2 MUST FIX (EC-1, EC-2) + 2 SHOULD TEST (EC-3, EC-4) + 2 DOCUMENT inline, bump plan v1.0 → v1.1 e seguir para `/deps-audit r1-4-x-1-review-caveats-cleanup` (esperado PASS — slice polish sem novas deps).
