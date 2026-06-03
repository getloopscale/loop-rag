# Plan: R1.4.x.1 — Absorb 10 MAJOR caveats do /review r1-4-x-retrievers-hardening

> **Version 1.1** — Cleanup slice que absorve as 10 MAJOR caveats reportadas pelo `/review r1-4-x-retrievers-hardening` (relatório em `.claude/knowledge-base/reviews/r1-4-x-retrievers-hardening-review-2026-06-03.md`). T2.1 introduz breaking change na API `composeFilter` (ADR D1) + promove `ParamBuilder` ao barrel público. Mantém R1.4.x estado limpo antes de R1.5 começar.
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 6 edge cases de `.claude/knowledge-base/reviews/r1-4-x-1-review-caveats-cleanup-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): T2.1 NEW public contracts EXTENDED — declarar `@usetheo/rag/retrievers` mudança de assinatura + ParamBuilder export (era `(none)`; quebraria plan-confidence em 49).
> - EC-2 (MUST FIX): T6.2 NEW — atualizar R1.5 + R2.1 SEED stubs com nota da breaking change para prevenir drift quando promovidos.
> - EC-3 (SHOULD TEST): T2.1 — snapshot-based SQL emit comparison para garantir refactor não regride byte-a-byte.
> - EC-4 (SHOULD TEST): T5.1 — EXPLAIN ANALYZE parse para garantir HNSW index usage (não apenas "no error").
> - EC-5 (DOCUMENT): T4.1 docstring rewrite — reference explícita a bash script como computer/asserter.
> - EC-6 (DOCUMENT): T6.1 — pre-write grep para verificar idempotência das CHANGELOG entries.

## Goal

> "Remove R1.4.x review debt by absorbing 10 MAJOR caveats reported by the parallel 7-agent /review pass so that the next slice (R1.5 pipeline orchestrator) inherits a clean retriever/embedder base, measured by `review_caveats_absorbed == 10` (caveats F-2 through F-11 each fixed by a named commit OR explicit ADR-dismissed in this plan)."

## Dogfood Evolution

- **metric_name**: `review_caveats_absorbed`
- **target_value**: `== 10` (1 per MAJOR caveat: F-2 vacuous test, F-3+F-10 ParamBuilder single-builder, F-4 composer alias docs, F-5+F-6 dead exports cleanup, F-7 EC-5 ADR backfill, F-8 SQL hardening ADR backfill, F-9 HNSW index test, F-11 dead env-set delete)
- **validation_command**: `bash scripts/dogfood-review-caveats-cleanup.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-4-x-1-review-caveats-cleanup.json`
- **severity**: blocking

## Context

`/review r1-4-x-retrievers-hardening` returned READY_TO_MERGE_WITH_CAVEATS com 38 findings — 1 CRITICAL (F-1 — absorvido inline em commit `e4eb008`) + 10 MAJOR + 13 MINOR + 14 INFO. R1.4.x merged via PR #5 + tag `v0.0.0-rc.5` em `2026-06-03`; plano arquivado em `completed/`.

As 10 MAJOR são alocáveis a este slice ou rolláveis em R1.5. User escolheu: cleanup slice agora, mantém R1.5 SEED desbloqueada para focar em LLM provider decision (CLAUDE.md #6).

Relatório /review: `.claude/knowledge-base/reviews/r1-4-x-retrievers-hardening-review-2026-06-03.md`.

## Objective

- [ ] F-2 (tests): Tighten T0.1 default_tokenizer_dispose_chains test — substituir vacuous `not.toThrow()` por module-level spy
- [ ] F-3 + F-10 + M-1 (architecture + retriever + minor): Refactor composeFilter para aceitar ParamBuilder por referência; eliminar replay loop + _offset constructor
- [ ] F-4 (architecture): Documentar c. alias coupling em JSDoc do composeFilter (path a — sem parameterizar; consumer count = 1)
- [ ] F-5 + F-6 (wiring + tests): Deletar 3 dead exports em dogfood-evidence.ts; atualizar docstring
- [ ] F-7 (cross-validation): Backfill ADR note em CHANGELOG `[Unreleased] > Changed` documentando EC-5 semantic resolution (null ≡ undefined ≡ opt-out)
- [ ] F-8 (cross-validation): Backfill ADR note em CHANGELOG `[Unreleased] > Changed` documentando SQL hardening discoveries (já parcialmente coberto; expandir)
- [ ] F-9 (domain-retriever): Add 1 integration test scenario com `SET LOCAL enable_seqscan = off` provando HNSW index usage
- [ ] F-11 (domain-embedder): Deletar redundant `process.env.OPENAI_API_KEY = 'sk-test-1234'` em openai-embedder.test.ts:431

## Integration Tests

### Existing contracts consumed
| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/retrievers` | Refactor composeFilter signature (mantém API legacy via overload OR sustitui — decidir em ADR D1) | R1.4 ADR D1 |
| `@usetheo/rag/embedders` | Tighten T0.1 test (spy do default tokenizer) | R1.3 ADR D1 |

### Existing integration tests this plan TOUCHES
| Test file | What changes | Why |
|---|---|---|
| `tests/integration/embedders/openai-embedder.test.ts` | (a) Substituir T0.1 default_tokenizer_dispose_chains por spy-based test; (b) Deletar linha 431 redundant env set | F-2 + F-11 |
| `tests/integration/retrievers/filter-composer.test.ts` | Atualizar 13 testes existentes para nova assinatura `composeFilter(filter, builder)` (se mudarmos API) OR manter — depende de ADR D1 | F-3 |
| `tests/integration/retrievers/vector-retriever.integration.test.ts` | Adicionar scenario `integration_uses_hnsw_index` com `SET LOCAL enable_seqscan = off` | F-9 |
| `src/retrievers/__tests__/param-builder.test.ts` | Atualizar testes refletindo nova API (sem _offset OR removendo) | F-3 (M-1) |
| `tests/_helpers/dogfood-evidence.ts` | Deletar 3 funções (`computeAggregate`, `resetEvidence`, `readCurrentEvidence`); atualizar docstring | F-5 |

### NEW integration tests this plan ADDS
| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| (none — apenas modifica existing) | | | |

### Test helpers introduced
| Helper file | Purpose | Consumers |
|---|---|---|
| (none — apenas modifica existing) | | |

### NEW public contracts EXTENDED
| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/retrievers` (BREAKING signature change + ParamBuilder NEW export) | `src/retrievers/index.ts` | **EC-1 absorbed**: T2.1 muda assinatura `composeFilter(filter, paramOffset: number)` → `composeFilter(filter, builder: ParamBuilder)` + promove `ParamBuilder` ao export público. R1.5/R2.1 SEED ainda não consumiram externamente (consumer count externo = 0); breaking change interno per ADR D1. CHANGELOG.md entry obrigatória em `Changed`. |

### Integration scenarios coverage matrix
| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | T0.1 default_tokenizer_dispose_chains com spy real | openai-embedder.test.ts | `defaultTokenizerSpy.dispose` called exactly once after embedder.dispose() |
| 2 | composeFilter aceita ParamBuilder por referência (sem replay) | filter-composer.test.ts | builder param count cresce monotonicamente; SQL emit válido |
| 3 | ParamBuilder sem _offset constructor | param-builder.test.ts | 5 unit tests passam; sem peekNext(); sem offset |
| 4 | integration_uses_hnsw_index | vector-retriever.integration.test.ts | `SET LOCAL enable_seqscan = off` + retrieve não erro; query plan usa Index Scan |
| 5 | dogfood-evidence.ts sem dead exports | typecheck implicit | tsc não emite errors; grep retorna 0 callers |
| 6 | composeFilter c. alias documentado em JSDoc | filter-composer.ts | JSDoc contém "emit fragments hardcode `c.` alias" |

## ADRs

### D1 — composeFilter API compatibility: substituir paramOffset por ParamBuilder por referência (breaking change interno)

**Decision:** Mudar assinatura pública de `composeFilter(filter: MetadataFilter | undefined, paramOffset: number): ComposedFilter` para `composeFilter(filter: MetadataFilter | undefined, builder: ParamBuilder): { where: string }`. ParamBuilder agora público (re-exportado de `src/retrievers/index.ts`). Vector-retriever passa o mesmo builder; composer faz bind nele.

**Rationale:** F-3 + F-10 review findings — double-builder + replay viola ADR D3 de R1.4.x ("centralize the convention"). Mudança elimina coupling oculto + remove peekNext() + remove _offset constructor parameter (M-1).

**Alternatives considered:**
- (a) Manter assinatura legacy + adicionar overload — rejeitado, duplicação confunde callers
- (b) Mudar para tableAlias parameter sem refactor de builder — rejeitado, não resolve F-3 (root cause)
- (c) Aceitar findings como acceptable debt — rejeitado, user explicitamente pediu cleanup slice

**Consequences:**
- Breaking change na public API `@usetheo/rag/retrievers` (composeFilter signature)
- R1.5 + R2.1 ainda não consumiram composeFilter externamente (apenas vector-retriever interno)
- CHANGELOG entry obrigatória em `Changed` documentando breaking
- ParamBuilder agora público — adicionar export em barrel

### D2 — c. alias coupling em filter-composer: documentar via JSDoc (path a)

**Decision:** Manter `c.metadata->>` hardcoded como hoje. Adicionar JSDoc explícito em composeFilter explicando o constraint: emit fragments assumem `chunks AS c` aliasing. Consumers devem aliasar chunks como `c` no SQL caller-side.

**Rationale:** F-4 + M-2 + M-12 — composer hardcoded to alias `c` couples to JOIN topology. Consumer count atual = 1 (vector-retriever); parameterizar é YAGNI até R1.5/R2.1 precisar. JSDoc surface o constraint para futuros consumers.

**Alternatives considered:**
- (a) Path b — parameterizar via `opts.tableAlias = 'c'` — rejeitado per YAGNI; 1 consumer
- (b) Inline-rewrite em consumer side — rejeitado, mais código que documentar uma vez

**Consequences:**
- R1.5 hybrid pipeline + R2.1 hybrid retriever, quando consumirem composeFilter, devem aliasar chunks como `c`
- Se segundo consumer apresentar alias diferente, revisitar para Path b

### D3 — F-7 EC-5 + F-8 SQL hardening: backfill via CHANGELOG `Changed` (não toca plano archived)

**Decision:** Plano R1.4.x archived em `completed/` permanece intacto (princípio "archive is final"). ADR backfills para F-7 (EC-5 null≡undefined semantic) e F-8 (SQL hardening discoveries) ficam em CHANGELOG.md `[Unreleased] > Changed`.

**Rationale:** Modificar plano arquivado quebra o histórico de decisões temporais. CHANGELOG é a canonical record para consumers (Inquebrável Rule 6). F-8 já parcialmente coberto; F-7 ainda não.

**Alternatives considered:**
- (a) Editar plano archived adicionando `## ADR addenda` — rejeitado, viola archive immutability
- (b) Criar ADR doc separado em `.claude/knowledge-base/adrs/` — rejeitado, infrastructure não existe ainda; over-engineer
- (c) CHANGELOG only — escolhido, simples e adequado

## Dependency Graph

```
T1 (F-2 + F-11 test cleanup — independent) ⇒ T2 (F-3 ParamBuilder refactor — touches composer + vector-retriever + tests)
                                              ⇓
T3 (F-4 c. alias JSDoc — independent)         T4 (F-5 + F-6 dead exports — independent)
T5 (F-9 HNSW test — independent)
T6.1 (F-7 + F-8 CHANGELOG — independent)
T6.2 (EC-2 SEED stubs — depends on T2 commit OR release tag rc.6)
T7 (Dogfood gate — depends on T1-T6)
```

T1, T3, T4, T5, T6.1 são paralelizáveis. T2 toca código compartilhado. T6.2 deve referenciar tag rc.6 (escrever genericamente; cite tag post-release no archive step).

## Dependencies

### Existing
- Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x subpaths consumidos as-is.

### New
(none)

### Removed
(none — F-5 deleta funções internas em test helpers; não afeta package.json#exports)

---

## Phase 1: Test cleanup (T1.*)

### T1.1 — F-2: Tighten T0.1 default_tokenizer_dispose_chains com module-level spy

#### Objective

Substituir vacuous `expect(() => e.dispose?.()).not.toThrow()` por spy-based assertion provando que o default tokenizer's `dispose` foi chamado. Simétrico ao injected-case test.

#### Files to edit
```
tests/integration/embedders/openai-embedder.test.ts — substituir T0.1 default test
```

#### Deep Dive

Atual (vacuous):
```ts
const e = createOpenAIEmbedder({ client });
expect(() => e.dispose?.()).not.toThrow();
```

Substituir por module-level spy via `vi.mock('../../../src/chunkers/tiktoken-tokenizer.js')`:
```ts
vi.mock('../../../src/chunkers/tiktoken-tokenizer.js', () => {
  const dispose = vi.fn();
  return {
    createTiktokenTokenizer: vi.fn(() => ({
      encode: () => [],
      decode: () => '',
      dispose,
    })),
  };
});
// ...
it('T0.1 default_tokenizer_dispose_chains', () => {
  const e = createOpenAIEmbedder({ client });
  e.dispose?.();
  const { createTiktokenTokenizer } = await import('../../../src/chunkers/tiktoken-tokenizer.js');
  const mockTokenizer = (createTiktokenTokenizer as ReturnType<typeof vi.fn>).mock.results[0]!.value;
  expect(mockTokenizer.dispose).toHaveBeenCalledTimes(1);
});
```

#### TDD
```
RED:    Atual test passes mesmo com `if (ownsTokenizer)` deletado (vacuous)
GREEN:  Após substituição, test FALHA se condicional deletado; PASSA se condicional present
REFACTOR: Mover mock setup para top do describe block; cleanup com afterEach vi.clearAllMocks
VERIFY: npm run test:integration -- openai-embedder
```

#### Acceptance Criteria
- [ ] T0.1 default_tokenizer_dispose_chains usa spy real
- [ ] Se `if (ownsTokenizer)` for deletado em openai-embedder.ts → test FALHA (negative invariant)
- [ ] Companion injected-test continua passando (não afetado pelo mock)
- [ ] Lint + typecheck clean

#### DoD
- [ ] 1 caveat absorbed: F-2

### T1.2 — F-11: Delete redundant OPENAI_API_KEY assignment

#### Objective
Deletar linha 431 redundante (describe-level beforeEach já garante env var).

#### Files to edit
```
tests/integration/embedders/openai-embedder.test.ts — delete linha 431
```

#### TDD
```
RED:    Linha 431 existe como dead code
GREEN:  Linha 431 removida; test continua passando (env var vem do describe beforeEach)
REFACTOR: None
VERIFY: npm run test:integration -- openai-embedder
```

#### Acceptance Criteria
- [ ] Linha 431 deletada
- [ ] Tests continuam green (describe beforeEach garante env)

#### DoD
- [ ] 1 caveat absorbed: F-11

---

## Phase 2: ParamBuilder refactor (T2.*)

### T2.1 — F-3 + F-10 + M-1: composeFilter accepts ParamBuilder by reference

#### Objective

Per ADR D1. Eliminate double-builder + replay loop. ParamBuilder torna-se público (re-exportado de barrel). composeFilter passa a aceitar builder por referência; sem _offset constructor.

#### Files to edit
```
src/retrievers/_internal/param-builder.ts — REMOVE _offset constructor + peekNext()
src/retrievers/__tests__/param-builder.test.ts — atualiza 5 testes (remove _offset cases)
src/retrievers/filter-composer.ts — nova assinatura composeFilter(filter, builder); return { where }
src/retrievers/vector-retriever.ts — passa mesmo builder; remove replay loop
tests/integration/retrievers/filter-composer.test.ts — atualiza 13 testes para nova API
src/retrievers/index.ts — adiciona export { ParamBuilder } no barrel
CHANGELOG.md — entry em [Unreleased] > Changed documentando breaking
```

#### Deep Dive

Nova assinatura:
```ts
// filter-composer.ts
export function composeFilter(
  filter: MetadataFilter | undefined,
  builder: ParamBuilder,
): { where: string } {
  if (filter === undefined) return { where: '' };
  const fragment = composeNode(filter, builder, 0);
  return { where: fragment };
}

// vector-retriever.ts uso simplificado
const builder = new ParamBuilder();
const vecPh = builder.bind(pgvectorToSql(vec) as string); // $1
const { where } = composeFilter(params.filter, builder);  // $2, $3, ...
// ... continua bindando collection, top_k no mesmo builder
const result = await pool.query<RawRetrievalRow>(sql, builder.getParams());
```

#### TDD
```
RED:    Atualizar 13 composer tests para nova assinatura (`composeFilter({...}, new ParamBuilder())`); todos falham antes da impl
RED:    Atualizar 5 param-builder tests (remove _offset cases; bind sempre começa em $1)
RED:    Vector-retriever fake-pool tests continuam green (SQL output equivalente)
RED:    EC-3 absorbed — `composeFilter_with_ParamBuilder_produces_identical_SQL_to_legacy_paramOffset` — snapshot byte-a-byte do SQL emit comparing pre-T2.1 vs post-T2.1 com inputs idênticos (3 cenários: sem filtro, $eq simples, $and aninhado). Garante zero regressão de placeholders.
GREEN:  Refactor composer + retriever; remove peekNext + _offset
REFACTOR: Documentar invariant: builder cresce monotonicamente; composer NEVER reseta
VERIFY: npm test && npm run test:integration -- retrievers/
```

#### Acceptance Criteria
- [ ] composeFilter signature: `(filter, builder: ParamBuilder) => { where: string }`
- [ ] ParamBuilder sem _offset, sem peekNext
- [ ] Vector-retriever passa o mesmo builder; sem replay loop
- [ ] 13 composer integration tests + 5 ParamBuilder unit tests passam
- [ ] Vector-retriever fake-pool tests passam (SQL output equivalente)
- [ ] Integration tests vector-retriever.integration.test.ts continuam green
- [ ] ParamBuilder exportado em barrel
- [ ] CHANGELOG entry em Changed

#### DoD
- [ ] 3 caveats absorbed: F-3, F-10, M-1

---

## Phase 3: c. alias documentation (T3.*)

### T3.1 — F-4: Document c. alias coupling via JSDoc (path a)

#### Objective
Per ADR D2. Documentar constraint inline em composeFilter JSDoc.

#### Files to edit
```
src/retrievers/filter-composer.ts — extend JSDoc de composeFilter
```

#### Deep Dive

Adicionar ao composeFilter JSDoc:
```ts
/** Top-level entry. (...)
 *
 * F-4 absorbed: emit fragments hardcode the `c.` alias for the chunks table.
 * Callers MUST alias `chunks AS c` in their SQL composition. If a future
 * consumer requires a different alias, parameterize via opts.tableAlias
 * (deferred per ADR D2 R1.4.x.1 path a — YAGNI; current consumer count = 1).
 */
```

#### TDD
```
RED:    JSDoc não menciona c. alias constraint
GREEN:  Adiciona paragraph documentando
REFACTOR: None
VERIFY: grep "c. alias" src/retrievers/filter-composer.ts returns ≥1
```

#### Acceptance Criteria
- [ ] composeFilter JSDoc contém "c.` alias" constraint paragraph
- [ ] Referência a ADR D2 R1.4.x.1

#### DoD
- [ ] 1 caveat absorbed: F-4 (M-2 + M-12 follow automaticamente — same coupling, same JSDoc)

---

## Phase 4: Dead exports cleanup (T4.*)

### T4.1 — F-5 + F-6: Delete 3 dead exports em dogfood-evidence.ts (EC-5 absorbed)

#### Objective
Remove `computeAggregate`, `resetEvidence`, `readCurrentEvidence` — zero callers (verified by /review wiring). Atualizar docstring lines 5-7 refletindo bash-script-owns-intersection.

**EC-5 (DOCUMENT):** Docstring rewrite DEVE explicitamente referenciar `scripts/dogfood-retrievers-hardening.sh` como computer/asserter do metric (não a vitest aggregator que foi reduzido a structural anchor). Frase exemplo: "Aggregate computation lives in `scripts/dogfood-retrievers-hardening.sh` (race-free bash+jq); this helper only records individual passes via `recordScenarioPass()`."

#### Files to edit
```
tests/_helpers/dogfood-evidence.ts — delete 3 funções + reescreve docstring
```

#### TDD
```
RED:    grep "computeAggregate\|resetEvidence\|readCurrentEvidence" tests/ src/ retorna apenas a própria definição + docstring
GREEN:  Delete + reescreve docstring
REFACTOR: None
VERIFY: tsc clean; bash scripts/dogfood-retrievers-hardening.sh ainda PASS
```

#### Acceptance Criteria
- [ ] 3 funções deletadas
- [ ] Docstring atualizada (sem menção a computeAggregate inside vitest)
- [ ] Typecheck clean
- [ ] Dogfood R1.4.x re-run continua PASS (não regrediu)

#### DoD
- [ ] 2 caveats absorbed: F-5, F-6

---

## Phase 5: HNSW index verification test (T5.*)

### T5.1 — F-9: Add integration test com SET enable_seqscan = off

#### Objective
Provar que retrieve usa HNSW index post-T2.1 refactor (ParamBuilder mudou $N substitution mas planner deve continuar hitting cosine index).

#### Files to edit
```
tests/integration/retrievers/vector-retriever.integration.test.ts — add 1 scenario
```

#### Deep Dive
EC-4 absorbed: `SET LOCAL enable_seqscan = off` apenas força planner a evitar seq scan; planner pode escolher outro index strategy. Para garantir HNSW especificamente, parse EXPLAIN ANALYZE plan tree procurando `Index Scan` com index name matching pattern HNSW.

```ts
it('integration_uses_hnsw_index_under_seqscan_off', async () => {
  const pool = await getPool();
  // seed pequeno corpus (≥10 chunks)
  // ...
  await pool.query('SET LOCAL enable_seqscan = off');
  const r = createVectorRetriever({ pool, embedder: stubEmbedder });
  const params = RetrieveParamsSchema.parse({ query: 'alpha', top_k: 3 });
  // Sucesso prova HNSW available; ausência de erro NÃO é suficiente
  await expect(r.retrieve(params)).resolves.toBeDefined();

  // EC-4 — EXPLAIN ANALYZE parsing
  // Re-executar a query EXATA com EXPLAIN para inspecionar plan
  // (use raw SQL para evitar re-binding; copy exact query from impl)
  const explain = await pool.query(
    `EXPLAIN (FORMAT JSON) SELECT c.id FROM embeddings e
     JOIN chunks c ON c.id = e.chunk_id
     ORDER BY e.vector <=> $1::vector ASC LIMIT 3`,
    [pgvectorToSql(stubEmbed('alpha'))],
  );
  const plan = explain.rows[0]['QUERY PLAN'][0].Plan as { 'Node Type': string; 'Index Name'?: string; Plans?: unknown[] };
  // Walk plan tree procurando por Index Scan + index name contendo 'hnsw' ou 'cosine'
  const hasHnswScan = walkPlan(plan, (node) =>
    node['Node Type']?.includes('Index Scan') &&
    /hnsw|cosine|embedding/i.test(node['Index Name'] ?? ''),
  );
  expect(hasHnswScan).toBe(true);
});
```

#### TDD
```
RED:    Sem scenario, HNSW usage não verificado
GREEN:  Add scenario; passa contra real pgvector
REFACTOR: None
VERIFY: npm run test:integration -- vector-retriever.integration
```

#### Acceptance Criteria
- [ ] 1 scenario adicionado
- [ ] PASSA contra real pgvector
- [ ] Não regression nos 7 scenarios existentes

#### DoD
- [ ] 1 caveat absorbed: F-9

---

## Phase 6: ADR backfills via CHANGELOG (T6.*)

### T6.1 — F-7 + F-8: CHANGELOG entries documenting EC-5 + SQL hardening (EC-6 absorbed)

**EC-6 (DOCUMENT):** Pre-write check obrigatório antes de adicionar entries:
```bash
grep -c "jsonb_typeof" CHANGELOG.md          # se > 0, F-8 extend EXISTING entry (não duplica)
grep -c "EC-5 semantic" CHANGELOG.md         # se > 0, F-7 entry já existe
grep -c "max_chunks_per_document" CHANGELOG.md  # contexto para F-7
```
Se entries já presentes, modificar OS existentes ao invés de adicionar duplicatas.


#### Objective
Per ADR D3. Backfill em CHANGELOG.md `[Unreleased] > Changed`.

#### Files to edit
```
CHANGELOG.md — adicionar 2 entries em Changed
```

#### Deep Dive

F-7 entry:
```markdown
- **R1.4.x EC-5 semantic clarification (post-/review F-7 backfill)**: `max_chunks_per_document != null` treats both `null` and `undefined` identically as "not provided" (opt-out from NOT IMPLEMENTED guard). This contradicted the plan's RED bullet wording (which expected null to throw) but honored the Deep Dive code (`!= null` per ADR D4) — the principled choice surfaced during implementation. Caller passing `{max_chunks_per_document: null}` does NOT trigger RetrieverError; only concrete `number` does.
```

F-8 entry (extend existing):
```markdown
- (extend existing Changed entry) ... O qualifier `c.metadata->>` e o `jsonb_typeof` guard foram surfaced por T3.1 integration tests contra real pgvector (NÃO declarado no plano R1.4.x v1.1 — drift honestamente documentado pós-/review F-8). Source comments em filter-composer.ts citam EC-6 absorption; commit `4b9d009` body explica diagnosis. Pre-merge ADR backfill via este CHANGELOG entry.
```

#### Acceptance Criteria
- [ ] 2 entries em CHANGELOG.md `[Unreleased] > Changed`
- [ ] Entries referenciam F-7 e F-8 stable IDs
- [ ] Linkam para `.claude/knowledge-base/reviews/r1-4-x-retrievers-hardening-review-2026-06-03.md`
- [ ] EC-6 absorbed — pre-write grep ran; sem duplicação de prosa

#### DoD
- [ ] 2 caveats absorbed: F-7, F-8

### T6.2 — EC-2 absorbed: Update R1.5 + R2.1 SEED stubs com nota da breaking change

#### Objective
EC-2: R1.5 SEED + R2.1 SEED stubs referenciam composeFilter implicitamente (ADR D1 do R1.4.x plan archived menciona ambos como consumers futuros). Breaking change em T2.1 deixa SEEDs stale; quando promovidos via /to-plan, code-author vai assumir API antiga.

#### Files to edit
```
.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-seed-plan.md — add nota
.claude/knowledge-base/plans/r2-1-hybrid-retrieval-seed-plan.md — add nota
```

#### Deep Dive

Adicionar section em ambos SEEDs:
```markdown
## R1.4.x.1 breaking change to absorb

`composeFilter` signature mudou em R1.4.x.1 (PR #6 / tag rc.6):
- ANTES: `composeFilter(filter: MetadataFilter | undefined, paramOffset: number): ComposedFilter`
- DEPOIS: `composeFilter(filter: MetadataFilter | undefined, builder: ParamBuilder): { where: string }`
- `ParamBuilder` agora é público — importar de `@usetheo/rag/retrievers`

Quando este SEED for promovido a real plan, atualize qualquer assinatura referenciada accordingly.
```

#### TDD
```
RED:    SEEDs não mencionam breaking change
GREEN:  Sections adicionadas
REFACTOR: None
VERIFY: grep "ParamBuilder" .claude/knowledge-base/plans/{r1-5,r2-1}-*.md returns ≥ 1 each
```

#### Acceptance Criteria
- [ ] R1.5 SEED tem section "R1.4.x.1 breaking change to absorb"
- [ ] R2.1 SEED tem section equivalente
- [ ] Ambas referenciam tag rc.6 (após release phase pos-merge)

#### DoD
- [ ] 1 caveat absorbed: EC-2 (T6.2)

---

## Phase 7: Dogfood gate (T7.*)

### T7.1 — Aggregate metric script

#### Files to edit
```
scripts/dogfood-review-caveats-cleanup.sh — NEW
.claude/knowledge-base/dogfood/evidence/r1-4-x-1-review-caveats-cleanup.json — NEW (gitignored)
```

#### Deep Dive

Script verificação:
```sh
#!/usr/bin/env bash
set -euo pipefail
EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-1-review-caveats-cleanup.json"
ABSORBED=0

# F-2: T0.1 default test usa vi.spyOn (não apenas not.toThrow)
grep -q "vi.mock.*tiktoken-tokenizer\|defaultTokenizerSpy\|mockTokenizer.dispose" tests/integration/embedders/openai-embedder.test.ts && ((ABSORBED++)) || echo "MISS: F-2"

# F-3+F-10+M-1: composeFilter signature (filter, builder)
grep -q "composeFilter(.*ParamBuilder.*)" src/retrievers/filter-composer.ts && ((ABSORBED+=3)) || echo "MISS: F-3+F-10+M-1"

# F-4: c. alias JSDoc
grep -q "c.\` alias\|c. alias" src/retrievers/filter-composer.ts && ((ABSORBED++)) || echo "MISS: F-4"

# F-5+F-6: dead exports removed
! grep -q "export function computeAggregate\|export function resetEvidence\|export function readCurrentEvidence" tests/_helpers/dogfood-evidence.ts && ((ABSORBED+=2)) || echo "MISS: F-5+F-6"

# F-7+F-8: CHANGELOG ADR backfills
grep -q "F-7\|EC-5 semantic clarification" CHANGELOG.md && ((ABSORBED++)) || echo "MISS: F-7"
grep -q "F-8\|SQL hardening.*surfaced" CHANGELOG.md && ((ABSORBED++)) || echo "MISS: F-8"

# F-9: HNSW index test
grep -q "integration_uses_hnsw_index\|enable_seqscan = off" tests/integration/retrievers/vector-retriever.integration.test.ts && ((ABSORBED++)) || echo "MISS: F-9"

# F-11: redundant env-set delete (line 431 OR equivalent location no longer has the assignment in T0.1 test body)
# Heuristic: count occurrences of `process.env.OPENAI_API_KEY = 'sk-test-1234'` in the file - should be ≤ 1 (only in describe-level beforeEach)
COUNT=$(grep -c "process.env.OPENAI_API_KEY = 'sk-test-1234'" tests/integration/embedders/openai-embedder.test.ts || true)
[ "$COUNT" -le 1 ] && ((ABSORBED++)) || echo "MISS: F-11 (count=$COUNT)"

mkdir -p "$(dirname "$EVIDENCE")"
echo "{\"review_caveats_absorbed\": $ABSORBED}" > "$EVIDENCE"

echo "Absorbed: $ABSORBED / 10"
if [ "$ABSORBED" -ne 10 ]; then
  echo "DOGFOOD FAIL: review_caveats_absorbed=$ABSORBED (want 10)"
  exit 1
fi
echo "DOGFOOD PASS: review_caveats_absorbed=10"
```

#### Acceptance Criteria
- [ ] Script aceita 10 caveats absorbed
- [ ] Evidence file gerado com `review_caveats_absorbed: 10`
- [ ] Determinístico (re-runs idênticos)

#### DoD
- [ ] Dogfood metric = 10
- [ ] CHANGELOG.md updated
- [ ] Plan archived to completed/ post-merge

---

## Coverage Matrix

| # | Caveat | Task | Resolution |
|---|---|---|---|
| 1 | F-2 vacuous test | T1.1 | spy-based test |
| 2 | F-11 redundant env-set | T1.2 | delete line |
| 3 | F-3 double-builder | T2.1 | composeFilter(filter, builder) |
| 4 | F-10 placeholder fragility | T2.1 | single-builder eliminates coupling |
| 5 | M-1 _offset debt | T2.1 | _offset removed |
| 6 | F-4 c. alias coupling | T3.1 | JSDoc constraint |
| 7 | F-5 dead exports | T4.1 | delete 3 funcs |
| 8 | F-6 aggregator coverage loss | T4.1 | combined with F-5 |
| 9 | F-7 EC-5 ADR backfill | T6.1 | CHANGELOG entry |
| 10 | F-8 SQL hardening ADR | T6.1 | CHANGELOG extend |
| 11 | F-9 HNSW test | T5.1 | enable_seqscan=off + EXPLAIN parse (EC-4) |
| 12 | M-2 + M-12 c. alias (forward flags) | T3.1 (M-2) / DEFERRED (M-12) | JSDoc OR document in R1.5 design |
| 13 | EC-1 NEW public contracts EXTENDED declaration | T2.1 plan section | absorbed via plan v1.1 table update |
| 14 | EC-2 R1.5/R2.1 SEED stale | T6.2 | nota breaking change em ambos SEEDs |
| 15 | EC-3 SQL snapshot test | T2.1 RED | snapshot test added |
| 16 | EC-4 EXPLAIN ANALYZE HNSW | T5.1 RED | EXPLAIN parse added |
| 17 | EC-5 docstring rewrite refs bash script | T4.1 | absorbed inline |
| 18 | EC-6 pre-write grep idempotência | T6.1 | absorbed inline |
| 19 | Dogfood evidence | T7.1 | Script + metric |

**Coverage: 19/19 (100%)** — 10 MAJOR + 6 ECs do edge-case review + 3 MINOR absorbed.

## Global Definition of Done

- [ ] All 8 tasks complete (T1.1, T1.2, T2.1, T3.1, T4.1, T5.1, T6.1, T6.2, T7.1)
- [ ] `npm test` + `npm run test:integration` green
- [ ] `npm run lint` 0 errors + `npm run typecheck` 0 errors
- [ ] File-size budgets respected (todos sob 500 LoC)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Added + Changed entries)
- [ ] `bash scripts/dogfood-review-caveats-cleanup.sh` → metric = 10
- [ ] Plan archived to `completed/` after merge

## Final Phase: Integration Validation

1. `npm test` green
2. `npm run test:integration` green against real pgvector container
3. `npm run lint` + `npm run typecheck` clean
4. `bash scripts/dogfood-review-caveats-cleanup.sh` → metric = 10
5. Manual smoke: `composeFilter` import via `@usetheo/rag/retrievers` + ParamBuilder via barrel funciona
