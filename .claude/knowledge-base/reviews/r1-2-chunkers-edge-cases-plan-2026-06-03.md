# Edge Case Review — r1-2-chunkers-plan v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-2-chunkers-plan.md` v1.0
Tasks analisadas: 11 (T0.1-T0.5, T1.1-T1.2, T2.1, T3.1, T4.1, T5.1)
Edge cases encontrados: 10 (MUST FIX: 4, SHOULD TEST: 4, DOCUMENT: 2)

## MUST FIX

### EC-1: Default `chunkSize=512, chunkOverlap=64` matematicamente incompatível com gate `5-15 chunks for 5kB MD`
- **Task afetada:** T2.1 (RecursiveCharacterChunker) + T5.1 (dogfood gate)
- **Família:** State / Format
- **Cenário:** Plan adota Blueprint R9 default `chunkSize=512`. Calculation: 5kB MD ≈ 5000 chars. cl100k_base avg ~4 chars/token → ~1250 tokens total. Com `chunkSize=512` e `chunkOverlap=64`, output esperado: `ceil((1250 - 64) / (512 - 64))` ≈ **2-3 chunks**. Gate target `5-15 chunks`. **Mismatch matemático.** Gate vai falhar deterministicamente na primeira execução.
- **Impacto:** Dogfood gate `chunk_count between 5-15` SEMPRE falha → bloqueia `/cycle-review` → R1.2 fica preso. Pior: pode levar a "tuning" silencioso de defaults para passar o gate, mascarando defaults sub-ótimos para o caso real (R1.5 pipeline orchestrator).
- **Fix sugerido:** Mudar Blueprint R9 / T2.1 defaults para `chunkSize=256, chunkOverlap=32` (alvo: ~1250 tokens / (256-32) ≈ 5-6 chunks). OU declarar fixture maior (~10kB) para atingir 5-15 com `chunkSize=512`. OU relaxar gate to `chunk_count >= 2` para 5kB (admite que original 5-15 era para `chunkSize=200~300`). Recommendation: bump defaults para `chunkSize=256, chunkOverlap=32` em T2.1 ADR + atualizar T5.1 fixture spec. **Decisão precisa ser registrada como ADR D7** ("default chunkSize tuned to satisfy slice gate").

### EC-2: Fixture `medium.md` shape unspecified — só "~5kB" não é suficiente
- **Task afetada:** T2.1 + T5.1
- **Família:** Format / Input
- **Cenário:** Plan diz `medium.md` deve ser ~5kB. NÃO especifica: número de parágrafos, número de headings (H1/H2/H3), distribuição de comprimento de linha. Fixture com 5kB de UM PARÁGRAFO único + zero headings produz chunks completamente diferentes vs fixture com 10 H2 sections + parágrafos distribuídos. Como HeadingAwareChunker chunk_count depende diretamente do número de heading-groups, fixture shape determina se gate passa.
- **Impacto:** Implementador escolhe fixture shape arbitrário → resultado não-reprodutível → dogfood gate falha intermitentemente.
- **Fix sugerido:** Em T5.1 + T2.1 Deep Dives, adicionar fixture spec: "medium.md deve ter: ≥ 5 H2 sections + ≥ 10 parágrafos de 200-400 chars cada + total ~5kB". Para satisfazer gate em AMBOS chunkers (Recursive AND HeadingAware), fixture precisa ter heading hierarchy + content density.

### EC-3: `HeadingAwareChunker` dogfood gate (5-15 chunks) NÃO é alcançável para docs com poucos headings
- **Task afetada:** T3.1 + T5.1
- **Família:** State / Format
- **Cenário:** HeadingAware groups consecutive LoadedChunks by `headingPath`. Se medium.md tem 3 H2 sections e content de cada cabe em 1 chunk, output = 3 chunks. Gate `5-15` → falha. Cenário oposto: 20 H2 sections cada com pouco conteúdo → 20 chunks. Gate falha. Recursive e HeadingAware têm distribuição de chunk_count fundamentalmente diferente.
- **Impacto:** Dogfood gate T5.1 scenarios 13-14 (`chunks_within_token_budget` + `chunk_count`) aplicadas a AMBOS chunkers vão falhar em pelo menos um.
- **Fix sugerido:** Em T5.1 ACs, separar gate por chunker: `recursive: 5-15 chunks for medium.md` (sólido) + `heading_aware: 3-20 chunks for medium.md` (margem para acomodar group count) OU dropar `chunk_count` assertion do HeadingAware (manter apenas `chunks_within_token_budget == 1.0` que é universal). Recommendation: dropar chunk_count do HeadingAware E mantê-lo para Recursive — registrar essa diferença em ADR.

### EC-4: RecursiveCharacterChunker — input com MÚLTIPLOS `sourceUri` é joined silenciosamente sob o primeiro
- **Task afetada:** T2.1
- **Família:** Input / State
- **Cenário:** Plan diz `sourceUri = first(input).meta.sourceUri ?? opts?.sourceUri ?? 'memory://buffer'`. Se input AsyncIterable contém LoadedChunks de FONTES DIFERENTES (e.g., pipeline orchestrator R1.5 incorretamente mistura 2 documentos), toda a saída ficaria atribuída ao primeiro sourceUri. Silent data corruption — chunks saem com sourceUri ERRADO para parte dos dados.
- **Impacto:** Downstream R1.5 → R0.1 `Chunk.document_id` resolve via sourceUri lookup; misassign quebra correspondência chunk↔document. Bug silencioso difícil de detectar.
- **Fix sugerido:** Em T2.1 Tasks, adicionar: "Se `seen` set de sourceUris no input has cardinality > 1, throw `ChunkerError('multiple sourceUri in input — chunker requires single source', null, { uris: [...] })`". Fail-fast over silent corruption (Inquebrável Rule 8). Adicionar TDD test `recursive_chunker_throws_on_mixed_sourceUri_input`.

## SHOULD TEST

### EC-5: `tiktoken@^1.0.22` WASM init em ESM Node 20+
- **Task afetada:** T1.2
- **Teste sugerido:** `tiktoken_tokenizer_wasm_init_works_in_esm()` — adicionar smoke test que faz `import { get_encoding } from 'tiktoken'` e chama `get_encoding('cl100k_base')` no setup da `tokenizer.test.ts`. Falha aqui significa que WASM init não funciona com LoopScaleRag's `"type": "module"` + `tsconfig.contract.json` setup, precisaria de Tox config (ex: `top-level-await` polyfill OU init explícito via `tiktoken/init`). Validar ANTES de buildar T2.1 sobre Tokenizer (T2.1 é blocked se Tokenizer não carrega).

### EC-6: Single oversized atomic token (e.g., URL 10kB sem separators) viola `chunks_within_token_budget == 100%`
- **Task afetada:** T2.1 + T5.1
- **Teste sugerido:** `recursive_chunker_emits_oversized_chunk_when_no_separator_descent_possible()` — fixture `tests/integration/chunkers/fixtures/single-long-url.txt` contém URL com 3000 chars sem espaço/quebra. Chunker chega ao `separators[-1]=""` e ainda assim chunk excede `maxTokens`. r2r linha 1278-1279 + 519-522 log warning + emit anyway. Test asserta: (a) warning log emitted, (b) chunk emitted (não bloqueia pipeline), (c) chunk.tokenCount > maxTokens documentado em meta. **Honestidade do gate**: ou (a) dogfood-gate.test.ts especifica que `chunks_within_token_budget` ignora chunks marcados como `oversize_atomic=true`, OU (b) o gate aceita 99%+ ao invés de 100% com rationale. Sem o test, gate vira "passes vacuously" para inputs adversariais e quebra silenciosamente em produção.

### EC-7: Tokenizer.dispose() em concorrência (race com encode)
- **Task afetada:** T1.2
- **Teste sugerido:** `tiktoken_tokenizer_encode_throws_after_dispose_in_concurrent_task()` — kick off async loop `for (let i = 0; i < 100; i++) { promise = tok.encode(text); ... }`; durante o loop, em outra microtask `tok.dispose()`. Assert: pending encodes either complete OR throw `ChunkerError` (NOT undefined behavior or `enc.free()` segfault crash). Node has no real threads but interleaving of microtasks na same tick can hit this — relevante para R1.5 pipeline que pode ter chunker rodando enquanto pipeline orchestrator cleanup.

### EC-8: HeadingAware — input com `headingPath: undefined` seguido de input com `["A"]`: 1 group ou 2?
- **Task afetada:** T3.1
- **Teste sugerido:** `heading_aware_undefined_then_defined_path_separates_groups()` — input array `[{ meta: { sourceUri, chunkIndex: 0 } /* no headingPath */ }, { meta: { sourceUri, chunkIndex: 1, headingPath: ['Title'] } }]`. Plano diz "fall through to recursive when undefined" — explicitly assert this means undefined and `["Title"]` são groups DIFERENTES (NOT joined). Sem o test, comportamento depende de ordem de implementação (key === undefined VS key === [] são diferentes em JavaScript Map).

## DOCUMENT

### EC-9: Consumers de `looprag/chunkers` precisam configurar bundler para WASM
- **Risco aceito:** `tiktoken` é WASM-bundled. Consumers em Vite/Next.js precisam `vite-plugin-wasm` + `vite-plugin-top-level-await`. LoopScaleRag não controla consumer bundler config. **Decisão honesta**: documentar em (a) README.md "Consumer notes" section quando este existir, OU (b) JSDoc do `createTiktokenTokenizer` factory com link para `tiktoken` docs sobre bundler setup. Plan T1.2 Acceptance Criteria já requer "JSDoc cita Q8 finding" — basta expandir para incluir bundler hazard. Risco aceito porque é hazard do `tiktoken` upstream, não do LoopScaleRag.

### EC-10: MVP joins all input into single string (memory cost)
- **Risco aceito:** T2.1 Deep Dives já documenta: "Streaming consideration: MVP joins to single string (simpler). Future optimization: streaming windowed merge. YAGNI per Inquebrável Rule 11." Para docs 100MB+ (large PDFs com R1.1 UnpdfLoader), memory pressure pode degradar perf. **Decisão honesta**: YAGNI até medirmos. Mantém R1.2 simples; R1.5 pode adicionar streaming chunker se métricas exigirem. Plano já documenta — nenhuma mudança necessária além de confirmar a nota está em T2.1.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T0.2 | 0 | 0 | 0 | 0 |
| T0.3 | 0 | 0 | 0 | 0 |
| T0.4 | 0 | 0 | 0 | 0 |
| T0.5 | 0 | 0 | 0 | 0 |
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 3 | 0 | 2 (EC-5, EC-7) | 1 (EC-9) |
| T2.1 | 4 | 2 (EC-1, EC-4) | 1 (EC-6) | 1 (EC-10) |
| T3.1 | 2 | 1 (EC-3) | 1 (EC-8) | 0 |
| T4.1 | 0 | 0 | 0 | 0 |
| T5.1 | 3 | 2 (EC-1, EC-2 — same root) + 1 (EC-3 propagation) | 1 (EC-6) | 0 |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **EC-1, EC-2, EC-3** são fundamentalmente o mesmo problema: defaults de chunker + fixture shape + gate target não convergem matematicamente. Fix conjunto: novo ADR D7 + revisão de T2.1 defaults + T5.1 fixture spec + T5.1 gate per-chunker.
- **EC-4** é a única edge case de data corruption — alta prioridade, fix simples (throw).
- **EC-5** desbloqueia T2.1/T3.1 — se WASM não funcionar em Node 20 ESM, plano todo precisa repivôt para `js-tiktoken` (ainda viável via DIP swap em D3).
- T0 (R1.1 review absorption) tasks zero edges — refactors limpos com baixo risco.
- T1.1 (interfaces) zero edges — type-only.
- T4.1 (subpath export) zero edges — pattern já validado por R1.1.

Após absorver os 4 MUST FIX (EC-1 através EC-4), bump do plano para v1.1 e seguir para `/deps-audit r1-2-chunkers` + `/plan-confidence r1-2-chunkers`.
