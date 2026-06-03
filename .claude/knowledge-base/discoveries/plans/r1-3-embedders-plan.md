# Discovery Plan: Embedders (stub + openai + local) — R1.3

> **Version 1.1** — Investiga como `r2r` (Python) implementa um ecossistema de embedders multi-provider (`openai.py` direct OpenAI client, `litellm.py` universal provider proxy, `ollama.py` local HTTP API, `utils.py` token-truncation helper) e como `supavec` (TypeScript) usa `@langchain/openai` + `@langchain/community` em DOIS contextos distintos: `controllers/embeddings.ts` (query-search embed) + `controllers/upload-file.ts` + `controllers/upload-text.ts` (document batch embed at ingestion) — o anti-pattern que CLAUDE.md refuta. Avalia o ecossistema TypeScript externo (5 candidates npm explícitos: `ai` Vercel core, `@ai-sdk/openai` provider, `@langchain/openai`, `openai` direct, `openai-edge` deprecated — Rule 9 evaluation) + local in-process (`@xenova/transformers` vs renamed `@huggingface/transformers` + alternatives — CLAUDE.md travado, mas Rule 9 evaluation precisa de evidência) e a integração com o schema R0.2 já travado em 1536-dim (`text-embedding-3-small`). Produz blueprint que permite ao `/to-plan` de R1.3 decidir: (a) interface `Embedder` shape (uma única ou multi-strategy), (b) provider abstraction (litellm-style proxy vs N native clients), (c) batch + retry + rate-limit pattern, (d) dimension handling (hardcode 1536 vs schema flexibility — note `src/vectorstore/schema.ts:121` já declara `dimensions integer` column; OpenAI text-embedding-3 family supports Matryoshka via `dimensions` API parameter at line 88 `_get_dimensions()` + line 96 `_get_embedding_kwargs()` of r2r openai.py), (e) test pattern para CI sem tokens reais (stub determinístico vs fixture vectors).
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 6 edge cases de `.claude/knowledge-base/reviews/r1-3-embedders-edge-cases-2026-06-03.md`:
> - EC-1 (MUST FIX): supavec scope expandido para incluir `controllers/upload-file.ts` + `controllers/upload-text.ts` (document batch embed pipeline, complementar ao query-only `controllers/embeddings.ts`). Time budget supavec 1h → 1.5h (split: 30min query path + 1h document path).
> - EC-2 (MUST FIX): Q5 expected answer captura `_get_dimensions()` (linha 88) + `_get_embedding_kwargs()` (linha 96) — Matryoshka dimension parameter (256/512/1024/1536 dentro do mesmo modelo text-embedding-3).
> - EC-3 (MUST FIX): Q7 candidatos npm explícitos (5: `ai`, `@ai-sdk/openai`, `@langchain/openai`, `openai`, `openai-edge`) em vez de "ai-sdk Vercel embed" vago.
> - EC-4 (SHOULD TEST): Halt-loop checkpoint Q6 litellm.py SKIM — hard-cap 30 min, abort with class signature only if time exceeded.
> - EC-5 (SHOULD TEST): Halt-loop checkpoint Q8 — verify @xenova/transformers vs @huggingface/transformers namespace transition (deprecation, model API compat, Node 20 engines).
> - EC-6 (SHOULD TEST): Halt-loop checkpoint Q5 — capture tiktoken model-to-encoding mapping (text-embedding-3-small → which encoding).
>
> Plus structural fixes: fabricated path `r2r/py/core/providers/agent/` removed from Out-of-Scope (subdir não existe; real subdirs aggregated em uma linha `{ingestion,orchestration,scheduler,auth,crypto,email,file,ocr}/`). Total time budget r2r 3h + supavec 1.5h + web 2h = ~6.5h.

**Slug:** `r1-3-embedders`
**Owner:** paulo
**Created:** 2026-06-03
**Time budget:** ~6h (per-project breakdown em D1)

## Context

Motivação imediata: CLAUDE.md § Roadmap macro declara R1.3 como **Partial (stub-only)** após R0.* + R1.1 + R1.2 shipped. Gate observável: `cosine(embed(x), embed(x)) == 1.0` (determinismo) + `pairwise_max_cosine_between_distinct_inputs < 0.95` (separação). Decisões travadas: 3 providers via interface `Embedder` (DIP) — `stub` (CI/testes), `openai` (produção, `openai ^4.77.0` já em `optionalDependencies`), `local` (`@xenova/transformers`).

Evidência adicional:

- **R0.2 schema shipped** com `vector(1536)` custom type para pgvector + tabela `embeddings` com `dimensions integer NOT NULL` + unique index `embeddings_chunk_provider_model` (chunk_id, provider, model). Multi-provider design já no schema; embedder API precisa expor `provider` + `model` + `dimensions` por chamada (R0.2 evidência em `src/vectorstore/schema.ts:112-126`).
- **R1.2 (Chunkers) shipped 2026-06-03** com `ChunkedFragment { text, tokenCount, meta }`. Embedder receberá `text` (string) — input contrato direto.
- **CLAUDE.md trava 1536-dim hardcoded** (`text-embedding-3-small`); cross-dimension support adiado. Discovery precisa avaliar se Letta-style "dimension-probe at startup" é viável dentro dessa trava, OR se manter strict.
- **Pergunta em aberto #5 (Reranker)** e **#6 (LLM provider)** dependem desse slice acontecer (#6 explicitly says "decidir ANTES de R1.5"). R1.3 desbloqueia o pipeline.
- **`openai ^4.77.0` em `optionalDependencies`** desde R0.1 — discovery precisa confirmar se a versão segue compat com `text-embedding-3-small` API (Batch API, embeddings endpoint shape).
- References disponíveis: `r2r/py/core/providers/embeddings/{__init__,openai,litellm,ollama,utils}.py` (~787 LoC total) + `supavec/packages/api/src/controllers/embeddings.ts` (210 LoC, usa `OpenAIEmbeddings` from `@langchain/openai`@^0.3.16). **Sem mem0/letta/langmem** disponíveis (não clonados).
- **Regra contracts-and-integration-tests-golden-rule** ativa: R1.3 implementation plan terá `## Integration Tests` section formal — discovery NÃO precisa dela.

## Objective

**Produzir um blueprint que permita a `/to-plan r1-3-embedders` decidir, com 95% de confiança e citações verificáveis, qual interface + provider abstraction + batch/retry/rate-limit + test-stub pattern adotar — confirmando ou refutando a hipótese MVP "Embedder interface + 3 impls (stub, openai, local @xenova) com 1536-dim hardcoded".**

Critérios mensuráveis de sucesso para o blueprint:

- [ ] Todas as 8 research questions respondidas com citação `arquivo:linha` em `.claude/knowledge-base/references/` ou URL com snapshot
- [ ] Tabela comparativa side-by-side: `r2r` (Python multi-provider direto + litellm proxy) vs `supavec` (TypeScript langchain wrapper) em 5 eixos (interface, deps, batch strategy, dimension handling, test pattern)
- [ ] Avaliação Rule 9 explícita por candidato TS: `ADOPT {lib} v{X.Y.Z}` OR `REJECT (rationale)` OR `DEFER (revisit por que)` — registrada para (a) chunkers tokenizer Q8 outcome reusado (tiktoken já adoptedo); (b) embedding libs `@langchain/openai`, `ai-sdk` (Vercel `embed`/`embedMany`), `@xenova/transformers` (CLAUDE.md travado mas precisa Rule 9 documentation); (c) OpenAI client `openai ^4.77.0` (já em optionalDependencies) — confirma ou refuta
- [ ] Decisão proposta sobre **interface `Embedder` shape** vs **multi-strategy plugin** com ADR (mirrors R1.2 D1)
- [ ] Decisão proposta sobre **provider abstraction** — direct OpenAI client + custom Embedder per provider (r2r openai.py style) vs litellm-proxy universal vs langchain Embeddings wrapper. Cross-ref `R0.2 schema` multi-provider already designed (provider + model + dimensions colunas).
- [ ] Decisão proposta sobre **batch + retry + rate-limit pattern** — r2r `truncate_texts_to_token_limit` (utils.py) + OpenAI batch API; supavec/langchain has its own; LoopScaleRag MVP deve adoptar?
- [ ] Decisão proposta sobre **dimension handling** — CLAUDE.md trava 1536; discovery confirma OR escala para dimension-probe se evidência forte
- [ ] Padrão de test stub demonstrado — determinismo (`encode(x) === encode(x)`) + separação (distinct inputs → distinct vectors) + CI sem token (stub seedeado, NÃO calls reais a OpenAI)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/` | `__init__.py` (9 LoC), `openai.py` (251 LoC) end-to-end, `utils.py` (36 LoC) end-to-end, `litellm.py` (317 LoC) **SKIM-only** (class signature + provider abstraction pattern; full body out — too generic for LoopScaleRag MVP), `ollama.py` (174 LoC) **SKIM-only** (out-of-scope local HTTP API — LoopScaleRag MVP uses @xenova/transformers, not Ollama HTTP) | 4 files target; openai.py + utils.py end-to-end (~290 LoC) — direct ancestor pattern. litellm + ollama skim (~490 LoC headers + class skeletons) for Q6 provider abstraction comparison only |
| `.claude/knowledge-base/references/r2r/py/pyproject.toml` | seções `[project.dependencies]` (openai/tiktoken) + `[project.optional-dependencies.core]` (litellm/ollama) | Mapeamento de deps Python (Corner 2) — pin versions cross-ref Q2 |
| `.claude/knowledge-base/references/r2r/py/tests/` | grep amplo `Embedder|EmbeddingProvider|embed_text|embedding_provider` em `unit/` + `integration/` | Padrão de fixture-based embedder test (espera-se ausência similar a R1.2 EC-1 — confirma greenfield pattern para LoopScaleRag) |
| `.claude/knowledge-base/references/supavec/packages/api/src/controllers/embeddings.ts` | end-to-end (210 LoC) | Padrão TS para QUERY-time embed: usa `OpenAIEmbeddings` from `@langchain/openai` + `SupabaseVectorStore.similaritySearch` — query→vector→search pipeline (EC-1 absorbed: este é o controller do `/embeddings` endpoint, NÃO document batch ingestion) |
| `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts` + `upload-text.ts` | embedding-relevant lines only (`new OpenAIEmbeddings` instantiation + `vectorStore.addDocuments(batch)` invocation) — NÃO ler langchain-langchain.RecursiveCharacterTextSplitter parts (já cobertos por R1.2 Q3 cache) | Padrão TS para DOCUMENT-time embed at ingestion: complementa embeddings.ts. EC-1 absorbed (R1.2 Q3 já leu langchain splitter parts — cite cache, skip re-read; foco em wiring `OpenAIEmbeddings` ↔ `SupabaseVectorStore` ↔ batch loop) |
| `.claude/knowledge-base/references/supavec/packages/api/package.json` | dep `@langchain/openai ^0.3.16` + `@langchain/community 0.3.22` apenas | Reuso de Q3 R1.2 lockfile evidence (langchain 24 transitive); novo: dimension handling? |
| Ecossistema TypeScript externo (web) | `@langchain/openai`, `ai-sdk` Vercel embed/embedMany, `@xenova/transformers`, `openai` npm (canonical) | Rule 9 evaluation — confirma/refuta hypothesis "openai client + own Embedder interface" |
| **Cross-reference local** | `src/vectorstore/schema.ts:112-162` (R0.2 embeddings table multi-provider design), `src/chunkers/types.ts:ChunkedFragment` (R1.2 input contract), CLAUDE.md travada `Embedder` interface description | Não em references/ mas load-bearing para wiring decisions; NOT counted in time budget |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/litellm.py` body (>50 LoC) | LoopScaleRag MVP deliberately rejects universal proxy pattern (CLAUDE.md trava 3 providers direct, NOT generic proxy); skim only for Q6 abstraction comparison; reading full body is scope creep |
| `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/ollama.py` body | Local provider em LoopScaleRag é `@xenova/transformers` (in-process), NÃO Ollama HTTP API. r2r ollama.py pattern não transfere — skim only for class signature |
| `.claude/knowledge-base/references/r2r/py/core/providers/llm/` | LLM provider belongs to R3.1 (answer API), not R1.3 — out of slice |
| `.claude/knowledge-base/references/r2r/py/core/providers/{ingestion,orchestration,scheduler,auth,crypto,email,file,ocr}/` | Adjacent providers — not embedder-specific; out of slice |
| `.claude/knowledge-base/references/supavec/packages/api/src/controllers/{chat,search,upload-*}.ts` | LLM chat + retrieval covered by R3.1 / R1.4; not embedder |
| Streaming embedders (output stream) | YAGNI — OpenAI Embeddings API is non-streaming; @xenova/transformers also batch-then-return. No streaming primitive needed for MVP |
| Multi-vector embedders (ColBERT, late interaction) | Out-of-scope MVP — R2.1 (hybrid retrieval) may revisit |
| Image/audio embedders (multimodal) | Out-of-scope MVP — text-only |
| Any provider NÃO em CLAUDE.md travada (Cohere, Voyage, Anthropic) | CLAUDE.md trava 3 providers; expansão requer ADR strategic |
| **R1.2 review findings absorption** | Fora deste discovery — pertence ao `/to-plan r1-3-embedders` (implementation plan T0 phase per R1.2 cadence) |
| **CLAUDE.md `text-embedding-3-small` + 1536-dim lock revision** | Out-of-scope alteração estratégica; discovery só CONFIRM ou flag-escalate se evidence forte (e.g., text-embedding-3-large with 3072-dim significantly outperforms in LoopScaleRag use case) |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** `r2r` 3h | `supavec` 1.5h | Web research (prior_art) 2h | Total ~6.5h.

**Rationale (v1.1 corrected — EC-1):** `r2r/py/core/providers/embeddings/` é 5 arquivos / ~787 LoC total. Target end-to-end (openai.py 251 + utils.py 36 = 287 LoC) + skim (litellm.py 317 + ollama.py 174 = 491 LoC headers/class signatures ~ 40 min) = ~3h budget. Supavec is `embeddings.ts` (210 LoC query-search controller) + embedding-relevant lines from `upload-file.ts` (259 LoC, R1.2 Q3 cache covers langchain splitter parts) + `upload-text.ts` (224 LoC, mesmo pattern) + package.json check + lockfile cross-ref to Q3 R1.2 evidence = **1.5h** (split 30min query path + 1h document path). Web research 2h porque embedding ecosystem TS evoluiu rápido (Vercel AI SDK `embed`/`embedMany` é novo em 2025-2026; @xenova/transformers renamed → `@huggingface/transformers`; ONNX vs WASM trade-offs).

**Alternatives considered:**
- "r2r 4h + supavec 0h" — rejeitado: supavec confirma com evidência local o custo langchain (já visto em Q3 R1.2 = 24 transitive deps); reuso de Q3 evidence + supavec embedding controller específico vale 1h.
- "Skip web research, confiar em CLAUDE.md decisões" — rejeitado: Vercel AI SDK `embedMany` é POST-CLAUDE.md draft (released 2024-2025); pode mudar trade-off vs direct `openai` client.
- "Investigação só de openai provider (skip litellm + ollama signature skim)" — rejeitado: Q6 (provider abstraction) precisa comparar LoopScaleRag's "3 native impls" vs litellm "1 proxy". Sem skim do litellm signature, decisão Q6 fica em hipótese.

**Stop condition — per question (mandatory):** Quando uma Fase A retorna 0 hotspots após 3 retries com variantes de query, marca a pergunta BLOCKED com razão "Fase A exhausted — no hotspots" e segue. NUNCA preencher com hotspots não relacionados.

**Stop condition — per project (mandatory):** Orçamento esgotado → marca remaining Qs daquele "projeto" (r2r / supavec / web) como BLOCKED "budget exhausted". Para web: per-Q WebSearch budget 40 min; 3 query variants se 0 hits.

**Anti-pattern:** NUNCA fabricar respostas Fase B nem citar URL sem snapshot. Honest BLOCKED com razão é obrigatório (Inquebrável Rule 3). Para web: NUNCA citar URL fora do allowlist; adicionar com inline rationale citando `r1-3-embedders` + data antes de citar.

**Consequences:** halt-loop pára num projeto quando orçamento esgota; blueprint expõe BLOCKED em seção dedicada.

### D2 — Investigation depth

**Decision:** **Read end-to-end** para `r2r/py/core/providers/embeddings/openai.py` (251 LoC) + `utils.py` (36 LoC). **SKIM** para `litellm.py` (top 50 LoC + `grep -n "^class\|def "` map + read methods that relate to provider abstraction signature) + `ollama.py` (top 50 LoC + class signature). **SKIM** `__init__.py` (9 LoC inline). **Grep + Read seletivo** para `r2r/py/tests/` (espera-se 0 hits para Embedder; ausência IS the answer per R1.2 EC-1 pattern). **Read end-to-end** para `supavec/packages/api/src/controllers/embeddings.ts` (210 LoC). Para web (prior_art): Read README + `package.json` via raw.githubusercontent.com + npmjs metadata; **NÃO ler** vendor blog como contrato (cycle-discover Anti-pattern #13).

**Rationale:** target classes do r2r openai.py somam 287 LoC end-to-end — manageable in <2h. litellm + ollama signature skim ~40min para Q6. Test file grep-then-read evita boilerplate.

**Alternatives considered:**
- "Grep tudo nos 5 arquivos r2r" — rejeitado: openai.py (251 LoC) tem retry/batch/dimension logic complexa que perde contexto sem read completo.
- "Read tudo (787 LoC end-to-end)" — rejeitado: litellm + ollama bodies não transferem para LoopScaleRag MVP (Out-of-Scope D); só class signature suffices.
- "Confiar em release notes de @xenova/transformers" — rejeitado por Anti-pattern #13.

**Consequences:** time budget viável; trade-off é que optimizations menores em litellm.py podem passar despercebidas — aceitável porque R1.3 MVP NÃO vai shippar litellm-proxy.

### D3 — Coverage Corner 5 (prior_art) ATIVO, NÃO deferido

**Decision:** Declarar `prior_art` como 5º corner ativo com 2 perguntas (Q7, Q8), em vez de marcar `<!-- DEFER-CORNER: prior_art | rationale -->`.

**Rationale:** Inquebrável Rule 9 (Não Reinvente) é load-bearing para R1.3 porque CLAUDE.md "Embedders | três providers via interface `Embedder` (DIP)" é decisão travada MAS reposicionável se Rule 9 evaluation mostrar TS lib madura ADOPT-able para um dos slots. Mesmo se CONFIRM (esperado), evaluation precisa estar no blueprint defendendo escolha contra reviewers futuros. Espelho de R1.2 D3.

**Alternatives considered:**
- "Deferir prior_art porque CLAUDE.md já travou" — rejeitado: travas locais (não strategic) podem ser revisadas com evidência; sem Rule 9 evaluation no blueprint, `/to-plan` downstream não tem documentação para citar "rejected X because Y".
- "Limitar prior_art a 1 pergunta cumulativa (embedding libs all-in-one)" — rejeitado: openai client (Q7) é dimensão distinta de local embedder lib (Q8 `@xenova` vs alternativas); cada uma merece avaliação Rule 9 separada.

**Consequences:** executor adiciona até 2 domínios ao allowlist com inline rationale (provavelmente nenhum — npmjs/registry/github já presentes do R1.1+R1.2). M2 checker valida 4 corners; declarar 5 é forward-compatible.

### D4 — Web allowlist additions deferred to executor

**Decision:** Não pré-aprovar adições. `/discover-execute` adiciona cada domínio JUST-IN-TIME com inline rationale citando `r1-3-embedders` + data.

**Rationale:** R1.1 + R1.2 já adicionaram `www.npmjs.com` + `registry.npmjs.org` + GitHub. Cobertura para R1.3 Q7/Q8. Improvável precisar de novos; se `@xenova/transformers` migrou para `huggingface.co/docs/transformers.js` (renamed), executor adiciona JIT.

**Consequences:** custo extra de ~5 min por adição (rationale + commit). Provavelmente zero adições.

### D5 — Convenção DEFER-CORNER

**Decision:** Sintaxe canônica (não aplicável neste plano — todos 5 corners ativos): `<!-- DEFER-CORNER: {corner-name} | {rationale-min-20-chars} -->`.

**Rationale:** Alinhamento com `discover-plan-golden-rule.md`. Regra inscrita para futuros discoveries.

**Consequences:** Nenhuma neste plano.

### D6 — Cross-reference com R0.2 schema + R1.2 ChunkedFragment + CLAUDE.md travas

**Decision:** Discovery NÃO investiga `src/vectorstore/` (R0.2) nem `src/chunkers/` (R1.2). Esses módulos são DADO (consumed pelo R1.3 implementation, não pelo discovery). Discovery foca em references/ + web.

**Rationale:** Blueprint cita esses paths como "consumed by implementation" mas NÃO investiga. Downstream `/to-plan` faz a wiring real. Espelha R1.2 D6.

**Alternatives considered:**
- "Adicionar Q9 sobre `embeddings` table schema fit" — rejeitado: shape já é dado (R0.2 ADR); discovery não vai re-decidir.

**Consequences:** blueprint cita `embeddings` table schema (provider/model/dimensions) + `ChunkedFragment.text` como contratos a respeitar mas não investiga.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | **Como o ecossistema testa embedders** (round-trip determinism, distinct-input separation, edge cases vazio/unicode, retry on rate-limit, mock vs real OpenAI calls in CI)? Pre-validação local v1.0 expects: r2r tests/ sem Embedder tests (R1.2 EC-1 pattern repeat) — confirma ausência IS the answer. | tests | (a) `.claude/knowledge-base/references/r2r/py/tests/` (espera-se BLOCKED, vira evidência); (b) `.claude/knowledge-base/references/supavec/` (controllers + qualquer test/eval/spec dir); (c) web fallback — README + repo de chosen TS embedding libs (Q7 candidates) | Três sub-grep paralelos: (a) `grep -rln "Embedder\|EmbeddingProvider\|embed_text\|embedding_provider" .claude/knowledge-base/references/r2r/py/tests/`; (b) `find .claude/knowledge-base/references/supavec -path "*eval*" -o -path "*test*" -o -path "*spec*" -name "*.ts" 2>/dev/null` + grep "OpenAIEmbeddings\|embedQuery\|embedDocuments"; (c) WebSearch "@xenova/transformers tests" OR "vercel ai sdk embed tests" — reuse Q7/Q8 hits | Para cada fonte com hits, ler teste + fixtures + assertion. Capturar: shape de input/output, mock pattern (vector seed? fixture vector?), determinism assertion, edge cases. Para fontes vazias, registrar **ausência É a resposta** com path + grep command. **Conclusion**: LoopScaleRag stub embedder design (deterministic seeded vector via hash(text)) é greenfield — confirma pattern já implícito em CLAUDE.md `stub (CI/testes)`. |
| Q2 | Que deps Python `r2r/py/core/providers/embeddings/*.py` importa? Foco: `openai` client version + `tiktoken` integration + retry/backoff lib (tenacity?) + `litellm` proxy shape? Versions pinned em pyproject.toml `[project.dependencies]` e `[project.optional-dependencies.core]`? | deps | `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/{__init__,openai,litellm,ollama,utils}.py` + `r2r/py/pyproject.toml` | SKIP Fase A — text-shape question. Grep `^import\|^from` em 5 arquivos + read pyproject.toml deps section | Para cada lib citada, capturar versão + role (HTTP client / tokenization / retry / proxy / local model). Identifica análogo TS por capability — input para Q7/Q8 prior_art | Tabela: lib → versão → role → citação. Identifica se r2r pin tiktoken na MESMA range usada em R1.2 (`>=0.8.0,<0.9.0`) — confirma compat. Identifica se r2r retry é stdlib (custom) ou lib (tenacity) — informa LoopScaleRag retry approach |
| Q3 | Que peso `@langchain/openai ^0.3.16` (single dep que supavec usa para `OpenAIEmbeddings`) impõe em transitive deps? Cross-ref Q3 R1.2 lockfile measurement (24 langchain entries) — quantas dessas são specific to `@langchain/openai` vs `@langchain/community`? | deps | `.claude/knowledge-base/references/supavec/packages/api/package.json` + `supavec/bun.lock` (reuse from R1.2 evidence) | SKIP Fase A — text-shape. Read package.json + grep `@langchain/openai` entries in bun.lock + read `@langchain/openai` dep tree | Capturar count of transitive deps specifically rooted at @langchain/openai (subtract from R1.2 Q3 total of 24) | Tabela: @langchain/openai → N transitive deps → ~size MB → comparação com direct `openai ^4.77.0` already in LoopScaleRag optionalDependencies. **Evidência empírica para CONFIRM `openai ^4.77.0` direct** (já travado) vs langchain wrapper |
| Q4 | Como r2r organiza embedder provider initialization (env vars, API key validation, fallback chain), local model storage (Ollama HTTP localhost vs in-process), retry/timeout configuration? Existe fixture-based test corpus para embedders? CI shape? | tools | `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/*.py` (env var reads) + `r2r/py/tests/` (find corpus/conftest for embedder) | SKIP Fase A — file-system inventory. Grep `os.environ\|getenv\|OPENAI_API_KEY` em embedders/ + `find .claude/knowledge-base/references/r2r/py/tests -type f \( -name "conftest.py" -o -name "fixtures.py" \) -path "*embed*"` 2>/dev/null | Read each env var hit + conftest if any. Capturar strategy (eager validation? lazy? fallback?) + storage pattern | Lista paths + estratégia. Recomendação direta para LoopScaleRag: env var `OPENAI_API_KEY` validation (R0.1 already has IdSchema env-var pattern via Zod); local model storage para `@xenova/transformers` — disco persistente ou in-process WeakMap cache? Cross-cita com R1.1 D4 fixtures-physical |
| Q5 | Qual o algoritmo step-by-step do `r2r openai.py` async batch embed (request shape, max batch size, retry on 429/500, dimension override via `text-embedding-3-*` model **+ Matryoshka `dimensions` parameter** — EC-2 absorbed)? Como `utils.py truncate_texts_to_token_limit` trabalha — usa tiktoken? Qual limit (8191 tokens for text-embedding-3-small)? | techniques | `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py` (251 LoC end-to-end; concrete method targets: linha 33 `__init__`, linha 88 `_get_dimensions()`, linha 96 `_get_embedding_kwargs()`, linha 102 `_execute_task` async, linha 153/172 `(async_)get_embedding`, linha 191/209 `(async_)get_embeddings`) + `utils.py` (36 LoC end-to-end) | `grep -n "^class\|    def \|    async def " .claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py` para mapa de método (note: r2r usa class methods 4-space indented, NÃO top-level functions) | Read end-to-end. Capturar: AsyncOpenAI client init, batch loop, retry decorator (tenacity?), **dimension parameter usage via `_get_dimensions()` (linha 88) + `_get_embedding_kwargs()` (linha 96) — Matryoshka feature: dimension={256, 512, 1024, 1536} controlled via OpenAI API kwarg, NÃO requer modelo diferente** (EC-2 absorbed), encoding_format params, error handling (AuthenticationError specifically), truncation strategy (truncate vs reject vs warn) | Pseudocode-style step-by-step + edge cases. Material direto para `src/embedders/openai-embedder.ts` algorithm. Capturar se r2r usa `text-embedding-3-small` default OR multi-model. **Capturar `dimensions` parameter usage explícito — confirms LoopScaleRag pode oferecer `EmbedderOptions.dimensions: 256\|512\|1024\|1536` sem mudança de schema R0.2 (column `dimensions integer` already accepts any).** Inquebrável Rule 9 honest credit: r2r é attribution source |
| Q6 | Qual o pattern de `r2r litellm.py` provider abstraction (class signature + method delegation)? Comparar com `ollama.py` direct HTTP API client (skim signature). **CRÍTICO**: LoopScaleRag escolhe (a) 3 native impls (mirror r2r openai/ollama style scaled DOWN to 3) vs (b) 1 universal proxy (litellm-style)? Cross-ref: `src/vectorstore/schema.ts:121-126` already declares `provider` + `model` + `dimensions` columns — multi-provider DESIGN already locked in R0.2 schema. | techniques | `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/litellm.py` SKIM + `ollama.py` SKIM | `grep -n "^class\|def \|async def " litellm.py ollama.py` para method maps; Fase B = Read class signature + first method body | Read class signature + first concrete method of each. Capturar: inheritance hierarchy, method override pattern, dispatch logic, provider switch | Tabela: litellm class → method signature → dispatch pattern; ollama class → method signature. Recomendação para LoopScaleRag: 3 native impls (stub, openai, local) per CLAUDE.md trava confirms; litellm-proxy abstraction NOT adopted (YAGNI: 3 providers ≠ N providers). ADR rationale anchored. |
| Q7 | **Rule 9 — TS embedding libs (network):** Comparar **5 candidatos explícitos por nome npm (EC-3 absorbed)**: (1) `ai` (Vercel core SDK with `embed`/`embedMany` functions), (2) `@ai-sdk/openai` (Vercel provider sub-package), (3) `@langchain/openai` (supavec uses), (4) `openai` (direct OpenAI client — already in LoopScaleRag optionalDeps `^4.77.0`), (5) `openai-edge` (verify deprecation status). Para "OpenAI embeddings call with batch + retry + tiktoken pre-truncation". Critérios: maintenance < 6mo, deps prod count, MIT-compat, batch API support, dimension override (Matryoshka), retry built-in. | prior_art | `npmjs.com/package/{ai,@ai-sdk/openai,@langchain/openai,openai,openai-edge}` + respective GitHub READMEs | WebSearch (3 query variants if 0 hits per candidate, total max 9 variants): `"openai npm" "embeddings" "node" 2026`, `"@ai-sdk/openai" embeddings`, `"@langchain/openai embeddings"` | WebFetch `registry.npmjs.org/{pkg}/latest` (5 calls) + each GitHub README. NÃO ler vendor blog > 18mo. Snapshot cada URL via sha256(`{url}\n---\n{content}`) | Tabela 5 linhas: lib → version → license → direct-deps-count → batch support → dimension override (Matryoshka kwarg?) → retry built-in (lib or none) → Rule 9 verdict (ADOPT v{X.Y.Z}/REJECT (rationale)/DEFER (revisit date)/CONFIRM `openai ^4.77.0`). Esperado CONFIRM direct `openai` client — mas snapshots documentam por que. Cross-cita Q3 supavec `@langchain/openai` weight evidence. |
| Q8 | **Rule 9 — TS local embedding libs (in-process):** Confirmar `@xenova/transformers` (CLAUDE.md travado) — qual a impl real (ONNX runtime? WASM?), Compatibility Node 20, model storage strategy, supported embedding models (Xenova/all-MiniLM-L6-v2? jina-embeddings-v2-small-en?). Alternativas (`@huggingface/transformers` — `@xenova` may have renamed, `onnxruntime-node`, `node-llama-cpp`)? | prior_art | npmjs/github for: `@xenova/transformers`, `@huggingface/transformers`, `onnxruntime-node`, `node-llama-cpp` | WebSearch `"@xenova/transformers" "embeddings" 2026 OR "@huggingface/transformers" node OR "onnxruntime-node" embeddings` (3 variants se 0 hits) | WebFetch registry.npmjs.org/{pkg}/latest + GitHub README. Snapshot mandatório | Tabela: lib → version → license → deps → engines.node → ONNX/WASM → bundled models → 384-dim support (MiniLM) vs 1536-dim (text-embedding-3-small) → Rule 9 verdict. Caveat: 384-dim local model NEQ 1536-dim openai — LoopScaleRag schema R0.2 column `dimensions integer` aceita mas pgvector index `vector(1536)` hardcoded. Flag dimension mismatch as ADR rationale anchor for `/to-plan` |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered (1 Q) |
| Dependencies | Q2, Q3 | Covered (2 Qs — r2r Python + supavec TS) |
| Tools | Q4 | Covered (1 Q) |
| Techniques | Q5, Q6 | Covered (2 Qs — openai algorithm + provider abstraction) |
| Prior art | Q7, Q8 | Covered (2 Qs — network embedding libs + local in-process libs) |

**Coverage: 5/5 corners covered (100%)** — distribuição 1-2-1-2-2 (total 8 questions, max 2 per corner, min 1 per corner — todos OK dentro budget 5-10). Mesmo shape do R1.2 — pattern estabelecido.

> Nota M2: checker `check_research_coverage.py` atual valida 4 canonical corners (tests/deps/tools/techniques). A 5ª (prior_art) é forward-compatible com cycle-discover v1.1 e NÃO causa cap. D3 documenta a escolha de não deferir.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Antes de responder Qx | Path `.claude/knowledge-base/references/{r2r,supavec}/{...}` declarado em Fase A existe (`Path.exists()`) | Marca Qx BLOCKED "path not found"; segue |
| Antes de responder Q7/Q8 (prior_art) | Domínio da URL alvo está no `.claude/rules/discover-web-allowlist.txt` (npmjs/registry/github já presentes; novos adicionados JIT com rationale citando `r1-3-embedders` + data) | Sem adição → BLOCKED "domain not allowlisted" |
| Per-question Fase A budget | Fase A ≥ 1 hotspot OR 3 query variants tentadas | Após 3 retries vazios → BLOCKED "Fase A exhausted" |
| Per-prior_art WebSearch budget | WebSearch ≥ 1 candidato OR 3 query variants | Após 3 retries vazios → BLOCKED "WebSearch exhausted" |
| Por URL citada | Snapshot escrito em `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/{sha256}.md` na MESMA iteração da citação (hash sobre `{url}\n---\n{content}`) | Sem snapshot → cap 49 por `snapshot_missing_or_corrupt`; executor regenera |
| Após responder Qx | Seção do blueprint sob Qx tem ≥ 1 citação (path local OU URL com snapshot) | Re-iterar Qx (1 retry max) |
| Por Q1 (tests) — R1.2 EC-1 lesson | Se r2r/supavec tests/ não testam Embedder, registrar **ausência É a resposta** como evidência. NÃO marcar BLOCKED | Observação registrada; siga |
| Por Q5 (openai algorithm) — load-bearing | Blueprint section deve explicitamente registrar: (a) batch loop, (b) retry strategy (lib or custom), (c) truncation strategy via tiktoken, (d) dimension param. **Cross-cita R0.2 schema** (`dimensions integer` column expects param per call) | Sem 4 elementos → re-iterar Q5 (1 retry max) |
| Por Q6 (provider abstraction) — CRITICAL | Blueprint section deve registrar contraste 3-native-impls vs 1-universal-proxy + recommendation com ADR rationale anchored in CLAUDE.md trava `três providers via interface Embedder` | Sem contraste → re-iterar Q6 (1 retry max) |
| **Por Q6 litellm.py SKIM — EC-4 time-box** | Per Q6 litellm.py SKIM (target ~40min budget per D1) — if reading time > 30 min, ABORT with partial answer captured (class signature `LiteLLMEmbeddingProvider(EmbeddingProvider)` + first method body only). Record explicitly: 'dispatch logic NOT analyzed; class signature suffices for ADR rationale 3-native-impls vs 1-universal-proxy comparison'. r2r litellm.py é 317 LoC; com decorator stack + retry logic + provider dispatch + multi-model normalization, mid-SKIM scope creep é real. | Abort + partial answer recorded; segue |
| **Por Q8 — EC-5 @xenova/@huggingface transition** | Para cada candidato `@xenova/transformers` e `@huggingface/transformers`, verificar via WebFetch: (a) deprecation notice em README ou package.json, (b) model loading API differences (`Xenova/all-MiniLM-L6-v2` namespace funciona em ambos? OR new package usa `huggingface/all-MiniLM-L6-v2`?), (c) bundled-vs-downloaded model strategy, (d) Node 20 engines compat declared. Sem essa verificação, Rule 9 verdict (ADOPT/REJECT/DEFER) fica em hipótese. | Re-iterar Q8 (1 retry max) |
| **Por Q5 — EC-6 tiktoken model-to-encoding mapping** | Per Q5 — quando capturar tiktoken usage em `openai.py` linha ~33 (init) + utils.py `truncate_texts_to_token_limit`, também capturar o model-to-encoding mapping: para text-embedding-3-small/3-large, qual tiktoken encoding name é usado? (Provavelmente `cl100k_base` via `encoding_for_model('text-embedding-3-small')` — confirma OR refuta). Fallback strategy se modelo não-reconhecido. Essa mapping é load-bearing para R1.3 implementation: LoopScaleRag tiktoken já está em uso (R1.2 chunkers); embedder reusa mesma instância OR cria nova? | Re-iterar Q5 (1 retry max) |
| Por Q7/Q8 (prior_art) | Veredict Rule 9 registrado: `ADOPT v{X.Y.Z}` OR `REJECT (rationale)` OR `DEFER (revisit date)` OR `CONFIRM (existing CLAUDE.md trava)` para cada candidato | Sem veredict → cap 49 por `rule9_verdict_missing`; executor adiciona |
| Mid-loop sanity | Total citações ≥ 1 por 200 palavras de prosa do blueprint | Adicionar citações em parágrafos sub-citados (1 retry max) |
| Per-project time budget | r2r 3h | supavec 1h | web 2h NÃO esgotado | Quando esgota → BLOCKED "budget exhausted"; avança |
| Antes de emitir `<promise>BLUEPRINT_COMPLETE</promise>` | 5/5 corners do blueprint têm seção populada AND cross-cutting r2r-vs-supavec table tem ≥ 5 linhas | Recusa promise; continua iterando |
| **Cross-reference R0.2 + R1.2 + CLAUDE.md anchor (mandatory)** | Blueprint cita pelo menos uma vez: (a) `src/vectorstore/schema.ts:112-126` (embeddings table `provider`/`model`/`dimensions` columns); (b) `src/chunkers/types.ts:ChunkedFragment.text` (R1.2 upstream contract); (c) CLAUDE.md trava `Embedders | três providers via interface Embedder (DIP)` | Sem citação → re-iterar (1 retry max) |

## Acceptance Criteria

- [ ] Todas as 8 research questions respondidas OR explicitamente BLOCKED com razão honesta
- [ ] 5/5 corners (tests/deps/tools/techniques/prior_art) com seção populada no blueprint
- [ ] Toda citação `.claude/knowledge-base/references/` aponta para path existente
- [ ] Toda URL tem snapshot em `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/{sha256}.md`
- [ ] Todo domínio web citado consta em `.claude/rules/discover-web-allowlist.txt`
- [ ] Q7 + Q8 registram veredict Rule 9 explícito (para `@langchain/openai`, `ai-sdk`, `openai` direct, `@xenova/transformers`, `@huggingface/transformers`, `onnxruntime-node` candidates)
- [ ] Pelo menos 3 ADRs no blueprint sintetizam decisões: (a) interface `Embedder` shape (mirror R1.2 D1), (b) provider abstraction 3-native vs 1-proxy (Q6), (c) dimension handling (Q5 + Q8 cross-cut — 1536 hardcoded vs configurable)
- [ ] Tabela comparativa side-by-side r2r vs supavec populada com 5+ linhas (interface, deps, batch strategy, dimension handling, test pattern)
- [ ] Time budget respeitado por projeto (r2r 3h | supavec 1h | web 2h)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint salvo em `.claude/knowledge-base/discoveries/blueprints/r1-3-embedders-blueprint.md`

## Global Definition of Done

- [ ] Fases completadas: `/discover-plan` → `/discover-edge-cases` → `/discover-plan-confidence` → `/discover-execute` → `/discover-confidence` → (se necessário) `/discover-improve` → re-score
- [ ] Veredict final `/discover-confidence` registrado no header do blueprint
- [ ] Zero fabricated citations (path local NÃO existe OR URL sem snapshot OR hash mismatch)
- [ ] Coverage Matrix 100% (5/5 corners ativos)
- [ ] ADRs do blueprint referenciam pelo menos um princípio:
  - **Inquebrável Rule 9** (Não Reinvente a Roda) — load-bearing para Q7/Q8
  - **Inquebrável Rule 11** (YAGNI) — não criar litellm-style universal proxy quando 3 providers suffices
  - **Inquebrável Rule 13.5** (DIP) — interface `Embedder` desacoplada de impl concreta; mirror R1.2 D1
  - **Inquebrável Rule 8** (fail-fast) — env var `OPENAI_API_KEY` validation eager, NOT lazy mid-batch
  - `.claude/rules/architecture.md` (DIP boundary check)
  - `.claude/rules/testing.md` (TDD pyramid + fixtures)
  - **CLAUDE.md § Componentes do pipeline** — Embedders travado em 3 providers via interface `Embedder` (DIP) + travas 1536-dim
  - **R0.2 schema** — `embeddings` table multi-provider design (`provider`/`model`/`dimensions` columns) per `src/vectorstore/schema.ts:112-126`
  - **R1.2 contract** — `ChunkedFragment.text` upstream input per `src/chunkers/types.ts`
