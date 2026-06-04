# Edge Case Review — r1-5-x-pipeline-review-caveats

**Data:** 2026-06-04
**Plano:** `.claude/knowledge-base/plans/r1-5-x-pipeline-review-caveats-plan.md` v1.0
**Tasks analisadas:** 11 (Phase 1 ×5, Phase 2 ×4, Phase 3 ×2)
**Edge cases encontrados:** 7 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 2)
**Veredito:** **PLANO PRECISA DE AJUSTE** (3 MUST FIX impedem implementação atômica)

## MUST FIX

### EC-1: TDD ordering — T1.1 interface bump quebra typecheck até T1.2 + T1.3 + e2e fixtures atualizarem

- **Task afetada:** T1.1 (+ T1.2, T1.3, T1.5 atomicidade)
- **Família:** State / TDD ordering
- **Cenário:** O grafo de dependência declara `T1.1 → T1.2 ∥ T1.3 ∥ T1.4 ∥ T1.5`. Mas adicionar 2 campos `readonly` REQUIRED ao `Embedder` interface quebra ATOMICAMENTE: (a) `src/embedders/stub-embedder.ts` (return object sem provider/model); (b) `src/embedders/openai-embedder.ts` (mesmo); (c) `tests/integration/pipeline/e2e.test.ts:60-69` (`createTestEmbedder()` adapter sem provider/model). Entre T1.1 land e T1.2 land, `npm run typecheck` falha. Per `cycle-implement.md` cada task é commit atômico, mas T1.1 isolado deixa branch `develop` com typecheck red — viola Inquebrável Rule 7 (testes verdes).
- **Impacto:** halt-loop do `/implement` em T1.1 GREEN phase falha; tests quebram antes de T1.2 começar. Stop condition #1 ("task fails to GREEN after 3 attempts") pode disparar incorretamente.
- **Fix sugerido:** Editar plano v1.0 → v1.1 — declarar T1.1 + T1.2 + T1.3 + adapter update em `tests/integration/pipeline/e2e.test.ts` como UM commit atômico (rename para T1.1-T1.3 composta) OU adicionar nova ADR D6 documentando o pattern "interface bump + all in-tree implementers in same atomic commit". `cycle-implement.md` precedent: R1.4.x.1 T2.1 (composeFilter breaking change) usou esse pattern.

### EC-2: R1.5 plan v1.1 → v1.2 amendment quebra attestation SHA256 existente

- **Task afetada:** T2.4
- **Família:** State / Integrity check
- **Cenário:** T2.4 edita `.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md` para amend ADR-DEFER. Mas existe `.claude/.attestations/r1-5-pipeline-orchestrator.sha256` (commit `6689857`) lockando hash da v1.1. Após o edit, qualquer `UserPromptSubmit` futuro referenciando `r1-5-pipeline-orchestrator-plan.md` vai disparar tamper warning + bloquear injection per attest-plan.sh design.
- **Impacto:** Próxima sessão que mencione R1.5 (incluindo este `/review` re-run no slice de cleanup) vai surfar tamper warning incorreto. Hook anti-injection bloqueia o plan data.
- **Fix sugerido:** Adicionar 1 step a T2.4 Tasks: `bash .claude/scripts/attest-plan.sh r1-5-pipeline-orchestrator` IMEDIATAMENTE após o edit, no MESMO commit. Atualiza o `.sha256` para v1.2.

### EC-3: `## Integration Tests > NEW public contracts EXTENDED` cita field-level extension mas golden rule espera SUBPATH addition

- **Task afetada:** T1.1 (Embedder interface bump) + T2.1 (IngestInput.collection_id)
- **Família:** Contract / Format
- **Cenário:** `contracts-and-integration-tests-golden-rule.md` define `plan_contract_extension_undeclared` (cap 49) para extensão de `package.json#exports`. Plano declara em "NEW public contracts EXTENDED" duas linhas — `@usetheo/rag/embedders` e `@usetheo/rag/pipeline` — mas estas são **field-level breaking changes** dentro de subpaths existentes, NÃO novos subpaths. Checker pode interpretar como "subpath não foi de fato adicionado" e ainda assim disparar o cap por desalinhamento semântico.
- **Impacto:** `/plan-confidence` pode aplicar `plan_contract_extension_undeclared` (cap 49 — INVALID) por interpretação literal do checker; OU pode passar livre se o checker procurar APENAS adições em `jq '.exports | keys[]'`.
- **Fix sugerido:** Adicionar nota explícita ao topo da sub-tabela: `"⚠️ Field-level breaking changes within EXISTING subpaths — não adiciona keys em package.json#exports. Documentado aqui para cross-cycle visibility per cycle-review.md, não para extensão de surface."`. Investigar comportamento do `check_integration_tests.py` antes de `/plan-confidence` rodar; se cap dispara incorretamente, adicionar grandfather marker apropriado OU usar `<!-- INTEGRATION-TESTS-GRANDFATHER: field-level breaking, not subpath addition -->`.

## SHOULD TEST

### EC-4: Runtime guard contra consumer que viola Embedder interface via `as any`

- **Task afetada:** T1.4 (+ createAnswerPipeline eager validation em `src/pipeline/index.ts:21-33`)
- **Teste sugerido:** `createAnswerPipeline_throws_on_embedder_without_provider_field` — passa `{...realEmbedder, provider: undefined as any}` no PipelineDeps; assert `createAnswerPipeline(deps)` throws `PipelineError` com context indicando `embedder.provider` ausente. Após T1.1, TS narrowing previne em compile time, MAS consumer com `as any` (ou JSON-deserialized config) pode burlar. Eager validation no factory captura.
- **Fix sugerido:** Adicionar 2 linhas à validação atual:
  ```ts
  if (typeof deps.embedder.provider !== 'string' || !deps.embedder.provider) {
    throw new PipelineError('embedder.provider required (string)', null, { ... });
  }
  ```

### EC-5: T3.2 CHANGELOG section "Documentation" não é Keep-a-Changelog canônico

- **Task afetada:** T3.2
- **Teste sugerido:** Nenhum teste — é correção cosmética. Mas pre-commit hook do CHANGELOG (se existir) pode rejeitar seção não-padrão. Manter consistência com Inquebrável Rule 6 que lista categorias permitidas: Added/Changed/Deprecated/Removed/Fixed/Security.
- **Fix sugerido:** Em T3.2 Deep Dives, substituir "Documentation: ADR-DEFER acknowledgment for tests/integration/llm-providers/" por "Changed: ADR-DEFER acknowledgment for tests/integration/llm-providers/ (per R1.5.x ADR D5)". A ADR-DEFER É uma mudança de contrato (estado declarado do plano), pertence a Changed.

## DOCUMENT

### EC-6: `Embedder.provider` literal union `'stub' | 'openai'` não acomoda R1.3.x `createLocalEmbedder` ainda

- **Risco aceito:** R1.3.x `createLocalEmbedder` está DEFERRED per Blueprint EC-7 path (c) — schema dim mismatch. Quando R1.3.x land, o union precisará extend para `'stub' | 'openai' | 'local'`. Esta extensão é trivial (1 char change na union literal) e o plano T1.1 Deep Dives já menciona isso. Sem ação agora.

### EC-7: R1.5 plan amendment fora do `completed/` lifecycle

- **Risco aceito:** R1.5 plan v1.1 está em `.claude/knowledge-base/plans/` (active) e ainda NÃO foi movido para `completed/` (PR develop→main ainda não cortado). Amendment em-lugar é honest per `audit-trail-rotation.md` que diz active plans são mutables enquanto o cycle do plano não fechou. Após PR de R1.5.x merge, mover R1.5 plan v1.2 para `completed/` per Global DoD.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T1.1 | 2 | 1 (EC-1) | 0 | 1 (EC-6) |
| T1.2 | 0 | 0 | 0 | 0 |
| T1.3 | 0 | 0 | 0 | 0 |
| T1.4 | 1 | 0 | 1 (EC-4) | 0 |
| T1.5 | 0 | 0 | 0 | 0 |
| T2.1 | 1 | 1 (EC-3 shared com T1.1) | 0 | 0 |
| T2.2 | 0 | 0 | 0 | 0 |
| T2.3 | 0 | 0 | 0 | 0 |
| T2.4 | 2 | 1 (EC-2) | 0 | 1 (EC-7) |
| T3.1 | 0 | 0 | 0 | 0 |
| T3.2 | 1 | 0 | 1 (EC-5) | 0 |

**Veredito:** PLANO PRECISA DE AJUSTE — 3 MUST FIX devem ser absorvidos em v1.0 → v1.1 antes de `/plan-confidence`:
1. **EC-1** Atomicidade T1.1 + T1.2 + T1.3 + e2e adapter update — adicionar ADR D6 OR re-organizar tasks
2. **EC-2** Re-attestation R1.5 plan após amendment — adicionar 1 step a T2.4 Tasks
3. **EC-3** Investigar comportamento de `check_integration_tests.py` para field-level extension; adicionar nota ou grandfather marker conforme necessário

SHOULD TEST + DOCUMENT podem ficar para v1.1 absorption opportunística OR ficar como tracked debt no slice se /plan-confidence não bater.

## Próximos passos recomendados

1. User absorve EC-1, EC-2, EC-3 em plan v1.0 → v1.1 (manualmente OR via amendment passo)
2. SHOULD TEST EC-4 (runtime guard) recomendado absorver junto — adiciona 1 RED test a T1.4
3. SHOULD TEST EC-5 (CHANGELOG section name) absorver em T3.2 Deep Dives
4. Re-rodar `/edge-case-plan` para verificar absorção limpa
5. Prosseguir `/deps-audit` → `/plan-confidence` → attest
