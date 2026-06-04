# Edge Case Review — r1-5-pipeline-orchestrator v1.0

Data: 2026-06-04
Plano analisado: `.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md` v1.0
Tasks analisadas: 13 (T1.1-T1.4, T2.1-T2.2, T3.1-T3.5, T4.1, T5.1, T6.1)
Edge cases encontrados: 9 (MUST FIX: 2, SHOULD TEST: 4, DOCUMENT: 3)

## MUST FIX

### EC-1: T3.2 ingest sem dim guard — pgvector raw error leak

- **Task afetada:** T3.2
- **Família:** Boundary / Format
- **Cenário:** Plan T3.2 Deep Dive chama `deps.embedder.embedBatch(chunks.map((c) => c.text))` e insere vectors diretamente. Se o embedder injetado retornar vetores com dim ≠ EMBEDDINGS_DIM (1536) — ex: consumer passa `createStubEmbedder({ dim: 384 })` para teste local OU `createLocalEmbedder` (R1.3.x future, Xenova all-MiniLM 384-dim) — pgvector lança erro raw `expected 1536 dimensions, not N` no momento do INSERT. Igual a R1.4 EC-3 que foi absorvido como dim guard em `createVectorRetriever:99-106`.
- **Impacto:** Erro raw pgvector vaza para consumer; status doc fica `failed` mas mensagem é unhelpful pra debugging; viola Inquebrável Rule 8 (erros tipados de domínio).
- **Fix sugerido:** Adicionar guard antes do INSERT em `ingestImpl`: se `vectors[0]?.length !== EMBEDDINGS_DIM`, lança `PipelineError('embedder dim mismatch', null, { expected: EMBEDDINGS_DIM, actual: vectors[0]?.length, embedder_class: deps.embedder.constructor.name })`. Mirror exato do R1.4 padrão. ~5 LoC + 1 RED test.

### EC-2: T3.2 ingest partial-failure deixa orphan chunks/embeddings

- **Task afetada:** T3.2
- **Família:** State / Resource
- **Cenário:** Plan T3.2 Deep Dive shows `try { /* insert chunks + embeddings */ } catch { /* UPDATE status='failed' */ throw PipelineError }`. Se falha acontece NO MEIO de `insertChunksAndEmbeddings` (ex: pgvector falha após 3 chunks inseridos de 5), `catch` block só atualiza `documents.status='failed'` mas NÃO reverte chunks+embeddings parcialmente inseridos. Esses orphans ficam vinculados a um doc com status `failed` — ocupam espaço, podem aparecer em queries de chunks (se não filtrar por document.status), violam invariante "doc ingest = all-or-nothing".
- **Impacto:** Data integrity drift; queries semânticas podem retornar chunks de docs failed; espaço desperdiçado; future re-ingest pode duplicar.
- **Fix sugerido:** Envolver `insertChunksAndEmbeddings` numa transação BEGIN/ROLLBACK explícita (`pool.connect()` + `client.query('BEGIN')` + ... + `client.query('COMMIT')` no try / `client.query('ROLLBACK')` no catch). Mirror exato do R1.4.x.2 T2.1 HNSW transaction wrap pattern (pgvector docs LITERAL). ~10 LoC delta vs plan v1.0 + 1 RED test cenário "embeddings INSERT throw mid-batch leaves zero chunks/embeddings persisted".

## SHOULD TEST

### EC-3: T2.1 short_id 7-char vs 8-char collision discriminator pode produzir inconsistência prompt↔extract

- **Task afetada:** T2.1
- **Teste sugerido:** `test_formatChunksForPrompt_collision_discriminator_consistent` — seed 2 chunks com últimos 7 chars idênticos (forçar colisão via factory `makeChunkRow(..., overrideIdSuffix='abc1234')` + `makeChunkRow(..., overrideIdSuffix='Xabc1234')`). Assert: prompt content tem `[abc1234]` para chunk1 + `[Xabc1234]` para chunk2 (8-char fallback); `shortIdMap` tem 2 entries (uma com key 7-char "abc1234", outra com key 8-char "Xabc1234"); `extractCitations(text + ' [abc1234] [Xabc1234]', shortIdMap)` returns 2 Citations com chunk_ids corretos. Cenário não fantasioso: cuid2 últimos-7 chars têm P(colisão)=N(N-1)/2/36^7 — para top_k=10 ainda ~10^-9 mas TESTE garante código não-fantasma trabalha correto se acontecer.

### EC-4: T3.4 LLM emit zero markers em non-empty corpus (LLM compliance failure)

- **Task afetada:** T3.4
- **Teste sugerido:** `test_answer_returns_empty_citations_when_llm_ignores_markers` — usar `createStubLlmProvider({ responseTransformer: () => 'plain answer without any markers at all.' })` + non-empty corpus. Assert: `result.answer === 'plain answer without any markers at all.'`, `result.citations === []`, NO throw. Valida que "LLM ignora instrução de markers" é caso compreendido (não exception). Distinguir de EC absorbed scenario #6 (empty corpus) — aqui corpus não-empty mas LLM compliance fail.

### EC-5: T1.3 OpenAI usage parcial (alguns campos null mid-response)

- **Task afetada:** T1.3
- **Teste sugerido:** `test_generate_handles_partial_usage_object` — mock OpenAI client returning `{ choices: [...], usage: { prompt_tokens: 100, completion_tokens: null, total_tokens: 100 } }`. Plan code maps `usage.completion_tokens` direct — TS may accept null but blueprint LlmResponse type says `completionTokens: number`. Assert: provider either coerces null→0 OR omits usage entirely. Defensive coding: `usage: result.usage && result.usage.completion_tokens != null ? {...} : undefined`. ~3 LoC delta.

### EC-6: T1.3 OpenAI `choice.message.content === null` when tool_calls path

- **Task afetada:** T1.3
- **Teste sugerido:** `test_generate_handles_null_content_with_tool_calls` — OpenAI API canonical: `ChatCompletionMessage.content: string | null` (null when assistant only emits tool_calls, no text). Plan code: `text: choice.message.content ?? ''` — coerces null→'' (loses signal). R1.5 baseline doesn't support tool_calls (per ADR D3 alternatives), so null content means LLM tried to call tool we didn't expose. Assert: provider returns LlmResponse with `text: ''` + `finishReason: 'tool_calls'` (or whatever finish_reason came back). Document via test that '' is intentional choice; downstream answer.ts handles empty text → empty citations naturally.

## DOCUMENT

### EC-7: T1.3 cross-domain `_internal/` import de `src/embedders/_internal/execute-with-backoff.ts`

- **Risco aceito:** Plan T1.3 Deep Dive já levanta isso explicitamente como comentário inline: opção (a) usar direct cross-domain import vs (b) extrair para `src/_shared/_internal/`. Plan escolhe (a) per Rule 11 YAGNI. Risco real: viola `architecture.md` DIP convention strict (que diz `_internal/` é privado do domain dir owner). MAS o file não tem dep cross-import (puro retry logic; nenhum import de embedder-specific code). Rule 11 dominância: extrair só quando 3rd consumer aparecer. **Document como ADR D5 no plano OU comentário inline JSDoc explicit em openai-llm-provider.ts citing Rule 11 + planned migration para R1.6 (se Anthropic vier).** Sem mudança de código v1.0.

### EC-8: T1.3 OPENAI_API_KEY env-gated live smoke (pre-existing skip pattern R1.3)

- **Risco aceito:** Plan T1.3 e T4.1 tabela "NEW integration tests" já documentam: `openai-llm-provider.test.ts` integration suite usa `OPENAI_API_KEY` env-gated. Pre-existing pattern de R1.3 `dogfood-embeddings.sh` + `openai-embedder.test.ts` (4 skips contabilizados em R1.4.x.2 implement-validate). Real risk: contributor sem `OPENAI_API_KEY` não exercita openai-llm-provider live; skip silencioso. **Mitigated by:** (a) unit tests via DI client cover code paths sans network; (b) consistent com R1.3 risk-acceptance. Plan já lista como skip esperado. Sem mudança v1.0.

### EC-9: T3.4 `makeId('trc')` prefix 3-char vs IdSchema `prefix.length 2-4` range

- **Risco aceito:** R0.1 IdSchema (commit `a191a83`) define prefix length range [2,4]. Plan usa `makeId('trc')` — 3 chars. Within range. Mas há ambiguidade pra cuid2 collisão entre trace_ids (top_k typicamente low; raro). **R0.1 contract layer já valida via Zod parse no AnswerSchema** — se trc prefix bug aparecer, Zod falha boundary parse. Belt-and-suspenders + AnswerSchema.parse() at boundary já no plan T3.4. Sem mudança v1.0.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T1.1 (LlmProvider types) | 0 | 0 | 0 | 0 |
| T1.2 (createStubLlmProvider) | 0 | 0 | 0 | 0 |
| T1.3 (createOpenAILlmProvider) | 4 | 0 | 2 (EC-5, EC-6) | 2 (EC-7, EC-8) |
| T1.4 (llm-providers barrel) | 0 | 0 | 0 | 0 |
| T2.1 (citations.ts) | 1 | 0 | 1 (EC-3) | 0 |
| T2.2 (prompt.ts) | 0 | 0 | 0 | 0 |
| T3.1 (pipeline types) | 0 | 0 | 0 | 0 |
| T3.2 (ingest.ts) | 2 | 2 (EC-1, EC-2) | 0 | 0 |
| T3.3 (query.ts) | 0 | 0 | 0 | 0 |
| T3.4 (answer.ts) | 2 | 0 | 1 (EC-4) | 1 (EC-9) |
| T3.5 (pipeline barrel) | 0 | 0 | 0 | 0 |
| T4.1 (e2e test) | 0 | 0 | 0 | 0 |
| T5.1 (dogfood) | 0 | 0 | 0 | 0 |
| T6.1 (CHANGELOG) | 0 | 0 | 0 | 0 |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **2 MUST FIX** (EC-1 dim guard + EC-2 ingest transaction wrap): ambos seguem patterns já estabelecidos no codebase (R1.4 EC-3 dim guard mirror + R1.4.x.2 T2.1 BEGIN/COMMIT mirror). Custo: ~15 LoC + 2 RED tests. Não cresce escopo — apenas honra invariantes existentes.
- **4 SHOULD TEST**: EC-3 (collision discriminator consistency), EC-4 (LLM compliance fail), EC-5 (partial usage), EC-6 (null content tool_calls path) — todos test additions, ~40 LoC delta total. Quick wins.
- **3 DOCUMENT**: EC-7 (cross-domain `_internal/` Rule 11 deferral) → adicionar como ADR D5 no plano OU inline JSDoc; EC-8 (OPENAI_API_KEY env-gated R1.3 precedent); EC-9 (trc prefix R0.1 IdSchema range) — zero LoC code change.

**Risco residual aceito:** Plan v1.0 não tem MUST FIX que indica defeito estrutural — ambos EC-1+EC-2 são padrões idiomáticos já provados no codebase. Após user absorver, esperado verdict `/plan-confidence` SHIPPABLE (>=90) já no first pass.

Após user absorver 2 MUST FIX + 4 SHOULD TEST + 3 DOCUMENT, bump plan v1.0 → v1.1 e prosseguir para `/deps-audit r1-5-pipeline-orchestrator` (esperado PASS — slice declara zero new deps) + `/plan-confidence`.
