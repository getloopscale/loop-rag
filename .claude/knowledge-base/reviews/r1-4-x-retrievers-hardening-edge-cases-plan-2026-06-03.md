# Edge Case Review — r1-4-x-retrievers-hardening-plan v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-4-x-retrievers-hardening-plan.md` v1.0
Tasks analisadas: 8 (T0.1-T0.3, T1.1, T2.1-T2.2, T3.1, T4.1)
Edge cases encontrados: 9 (MUST FIX: 2, SHOULD TEST: 4, DOCUMENT: 3)

## MUST FIX

### EC-1: T0.1 — caller-supplied vs default tokenizer ownership semantics undefined

- **Task afetada:** T0.1 (R1.3 F-arch-1 — default tokenizer DI lifecycle)
- **Família:** State / API contract
- **Cenário:** `createOpenAIEmbedder` opcionalmente recebe `tokenizer` via `opts.tokenizer`. T0.1 RED test asserta `tokenizer.dispose()` é chamado em `embedder.dispose()`. Mas: **(a) tokenizer DEFAULT** (criado internamente pela factory) — embedder OWNS lifecycle → dispose deve cascade. **(b) tokenizer INJECTED** (caller passou `opts.tokenizer`) — caller owns lifecycle; embedder NÃO deve auto-dispose (mata o tokenizer compartilhado entre múltiplos consumers). Plano não distingue os dois casos.
- **Impacto:** Caller que injeta um shared tokenizer (pattern esperado em R1.5 pipeline orchestrator quando MULTIPLE embedders dividem um tiktoken instance) perderá o tokenizer ao primeiro `embedder.dispose()`, quebrando o segundo. Pior caso: cross-embedder corruption.
- **Fix sugerido:** T0.1 Deep Dive: track ownership via flag `const _ownsTokenizer = opts.tokenizer === undefined`; em `dispose()`, condicional: `if (_ownsTokenizer) tokenizer.dispose?.()`. Adicionar TDD `openai_embedder_does_not_dispose_injected_tokenizer` + `openai_embedder_disposes_default_tokenizer_only`.

### EC-2: T4.1 — Dogfood "8 named scenarios" enumeration unclear; aggregation across multiple test files unspecified

- **Task afetada:** T4.1 (dogfood gate)
- **Família:** State / aggregation
- **Cenário:** Plan T4.1 declara `retrievers_hardening_gates_passed == 8` agregando "8 named scenarios from T0.1-T0.3 + T1.1 + T2.1 + T2.2 + T3.1". Mas: (a) são 7 tasks listadas, não 8 — math off; (b) os testes vivem em pelo menos 4 arquivos diferentes (`openai-embedder.test.ts`, `fixtures.test.ts`, `vector-retriever.test.ts`, `vector-retriever.integration.test.ts`, `param-builder.test.ts`, `filter-composer.test.ts`); (c) plano não enumera os títulos EXATOS dos 8 scenarios que o jq deve grepear (R1.3 dogfood gate enfrentou problema similar com naming drift).
- **Impacto:** Script `dogfood-retrievers-hardening.sh` retorna `value=0` (ou inconsistente) por causa de regex mismatch entre named scenarios e títulos reais. R1.4.x não converge.
- **Fix sugerido:** T4.1 acrescentar tabela explícita "8 named scenarios with EXACT test titles + file paths" no Deep Dive. Exemplo:
  ```
  | # | Scenario title | Test file |
  |---|---|---|
  | 1 | "T0.1 default_tokenizer_dispose_chains" | openai-embedder.test.ts |
  | 2 | "T0.2 wraps_raw_tokenizer_error" | openai-embedder.test.ts |
  | 3 | "T0.3 oversized_txt_exists" | fixtures.test.ts |
  | 4 | "T1.1 filter_composer_resolves_at_public_path" | filter-composer.test.ts |
  | 5 | "T2.1 ParamBuilder_bind_returns_placeholder" | param-builder.test.ts |
  | 6 | "T2.2 rerank_undefined_does_not_throw" | vector-retriever.test.ts |
  | 7 | "T3.1 integration_filter_gt_real_pgvector" | vector-retriever.integration.test.ts |
  | 8 | "T4.1 retrievers_hardening_aggregate_metric" | dogfood-gate.test.ts (NEW) |
  ```
  Adicionar `dogfood-gate.test.ts` (NEW) como wrapper agregador que reads evidence file produzido pela suite.

## SHOULD TEST

### EC-3: T0.3 — fixture file size precisa safety margin acima de 8191 tokens

- **Task afetada:** T0.3 (oversized.txt fixture)
- **Teste sugerido:** `oversized_txt_exceeds_safety_margin_9000_tokens()` — em vez de `> 8191`, asserta `>= 9000` tokens. tiktoken BPE drift entre versions + content variation podem produzir 8200 num run e 8180 no próximo. Safety margin evita flake intermitente. Recommendation: gerar fixture via Lorem Ipsum repetido ~50KB; tokenize uma vez; commit O resultado.

### EC-4: T1.1 — pre-flight grep para TODAS as referências a `filter-composer` antes do file move

- **Task afetada:** T1.1 (promote filter-composer)
- **Teste sugerido:** Antes do file move, adicionar pre-flight check: `grep -rn "filter-composer" src/ tests/ | grep -v "filter-composer.test.ts"` para enumerar todos os consumers. Plano lista 2 (vector-retriever.ts + index.ts) mas pode existir outros (e.g., R0.x retrieval test, future hybrid). Adicionar como verificação manual em Acceptance Criteria: "grep `_internal/filter-composer` retorna 0 ACROSS THE ENTIRE REPO".

### EC-5: T2.2 — `params.max_chunks_per_document === null` case

- **Task afetada:** T2.2 (Boolean invariant guards)
- **Teste sugerido:** `vector_retriever_max_chunks_per_document_null_does_not_throw()` — caller bypassing Zod with `{max_chunks_per_document: null}` slips the strict `!== undefined` check. ADR D4 says rerank/recency_bias use Boolean(); `max_chunks_per_document` is DIFFERENT invariant (presence). With `null`, current code does NOT throw → silent ignore. Either: (a) extend to `params.max_chunks_per_document != null` (handles null + undefined) OR (b) document the null-edge-case acceptably.

### EC-6: T3.1 — `integration_filter_gt_nullif_handles_string_metadata` precisa seed deliberadamente misto

- **Task afetada:** T3.1 (vector-retriever.integration.test.ts)
- **Teste sugerido:** O scenario "PRE-FILTER $gt numeric NULLIF unaffected by string data" só prova o defensive NULLIF se o corpus EFETIVAMENTE conter mixed-type metadata (e.g., `{score: 0.5}` em alguns chunks + `{score: "abc"}` em outros). Plano não especifica como factory `makeChunkRow` será extended para emitir mixed types. Adicionar nota: "seed corpus must include AT LEAST 1 chunk with numeric score + 1 chunk with string score + 1 chunk WITHOUT score; assert `$gt: 0.0` returns only numeric matches, no SQL error".

## DOCUMENT

### EC-7: T0.2 — fail-loud test contract decision precisa ADR-style note

- **Risco aceito:** T0.2 plan oscila entre "tighten test to assert wrapping" e "document contract via comment". Ambos paths são aceitáveis mas mutuamente exclusivos. Adicionar ADR-style decision em T0.2 Deep Dive: ESCOLHIDO Path A (tightening test + try/catch wrap) OU Path B (document caller responsibility); justificar com Inquebrável Rule 8 (fail-fast). Sem decisão explícita, T0.2 fica ambíguo e implementador pode escolher arbitrariamente. Risk aceito = ambiguidade documentada honestamente.

### EC-8: T2.1 — `bind(undefined)` lets undefined reach pg driver

- **Risco aceito:** Per Inquebrável Rule 11 (YAGNI), `ParamBuilder.bind(value: unknown)` aceita qualquer valor incluindo `undefined`. Se caller passa undefined, pg driver erros propagam diretamente. Adicionar nota em T2.1 Deep Dive: "Caller responsibility — RetrieveParamsSchema.parse() upstream guarantees no undefined in filter values; ParamBuilder não revalida."

### EC-9: T1.1 — empty `_internal/__tests__` dir cleanup

- **Risco aceito:** Após mover `filter-composer.test.ts` para `tests/integration/retrievers/`, o diretório `tests/integration/retrievers/_internal/` fica vazio (assumindo que era o único arquivo lá). vitest glob `tests/integration/**/*.test.ts` continua funcionando normalmente, mas o diretório vazio é cosmético. Adicionar passo opcional ao T1.1: `rmdir tests/integration/retrievers/_internal/ 2>/dev/null` (ignora erro se não vazio).

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 (tokenizer DI lifecycle) | 1 | 1 (EC-1) | 0 | 0 |
| T0.2 (fail-loud contract) | 1 | 0 | 0 | 1 (EC-7) |
| T0.3 (oversized.txt fixture) | 1 | 0 | 1 (EC-3) | 0 |
| T1.1 (promote filter-composer) | 2 | 0 | 1 (EC-4) | 1 (EC-9) |
| T2.1 (ParamBuilder) | 1 | 0 | 0 | 1 (EC-8) |
| T2.2 (Boolean guards) | 1 | 0 | 1 (EC-5) | 0 |
| T3.1 (integration test) | 1 | 0 | 1 (EC-6) | 0 |
| T4.1 (dogfood gate) | 1 | 1 (EC-2) | 0 | 0 |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **EC-1 (tokenizer ownership)** é o edge case mais sutil — surface area cross-slice (R1.5 pipeline orchestrator vai compartilhar tokenizer). Fix de ~3 linhas (`_ownsTokenizer` flag); custo zero.
- **EC-2 (dogfood scenario enumeration)** é high-risk pois R1.3 já enfrentou problema similar de naming drift causando re-runs do dogfood gate. Tabela explícita previne 1-2 iterações de debug.
- **EC-3 + EC-4 + EC-5 + EC-6** são quick-wins durante implementação; ≤ 1 linha de código por fix OR um teste extra.
- **EC-7 + EC-8 + EC-9** são honest-acceptance items; viram comments inline no plan.

Após absorver os 2 MUST FIX (EC-1, EC-2) + 4 SHOULD TEST (EC-3..EC-6) + 3 DOCUMENT inline, bump plan v1.0 → v1.1 e seguir para `/deps-audit r1-4-x-retrievers-hardening` (esperado PASS — nenhuma nova dep) + `/plan-confidence`.
