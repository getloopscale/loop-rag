# Discover Edge Case Review — r1-3-embedders

Data: 2026-06-03
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-3-embedders-plan.md` v1.0
Research questions analisadas: 8 (Q1-Q8)
Edge cases encontrados: 8 (MUST FIX: 3, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: supavec scope incompleto — embeddings.ts é query-search, NÃO document batch embed
- **Question afetada:** Q1, Q3, Q5 (todas referenciam só `controllers/embeddings.ts`)
- **Família:** Scope / Reference path
- **Cenário:** Plano In-Scope lista apenas `supavec/packages/api/src/controllers/embeddings.ts` (210 LoC). Pre-validação local revela que esse arquivo é o controller do `/embeddings` HTTP endpoint que embeda a QUERY do usuário e roda similarity search via `SupabaseVectorStore` — **não é** o pipeline de batch document embedding na ingestão. O pattern "OpenAIEmbeddings + SupabaseVectorStore.addDocuments()" para batch-embed-on-ingest mora em `upload-file.ts` (259 LoC) + `upload-text.ts` (224 LoC), já lidos pelo R1.2 Q3 como anti-pattern langchain. Sem incluir esses arquivos, o blueprint cobre só metade do "embedder usage em supavec".
- **Impacto:** Q5 (algoritmo batch) e Q3 (dep weight specific to @langchain/openai vs community) ficam under-investigated. ADR D2 supavec time budget 1h fica ENGANADO sobre o que vai ler.
- **Fix sugerido:** In-Scope `supavec` row add: `controllers/upload-file.ts` + `controllers/upload-text.ts` (cite R1.2 Q3 cache para skip já-lido langchain dep parts; foco em embedding wiring específico — `new OpenAIEmbeddings({...})` + `vectorStore.addDocuments(batch)` linhas). Bump supavec time budget 1h → 1.5h (30min embeddings.ts + 1h upload-* document path).

### EC-2: Q5 expected answer perde `_get_dimensions()` + Matryoshka `dimensions` parameter
- **Question afetada:** Q5 (r2r openai.py algorithm)
- **Família:** Interpretation / Method
- **Cenário:** Plano Q5 expected answer menciona "dimension override via text-embedding-3-* model" vaga. Pre-validação local confirma `r2r openai.py:88 _get_dimensions()` + `:96 _get_embedding_kwargs()` — métodos dedicados que passam `dimensions` parameter para OpenAI Embeddings API (feature Matryoshka da família text-embedding-3: dimension pode ser 256, 512, 1024, 1536 controlled via API kwargs, NÃO requer modelo diferente). Cross-cut com R0.2 schema: `src/vectorstore/schema.ts:121` declara `dimensions integer NOT NULL`, ou seja, **multi-dimension dentro do mesmo modelo já é suportado pelo schema**. Sem capturar esse pattern, R1.3 ADR sobre dimension handling fica sem evidence anchor.
- **Impacto:** Blueprint conclui "1536 hardcoded — CLAUDE.md travado" sem registrar que OpenAI API suporta `dimensions=256|512|1024|1536` no mesmo modelo — perde flexibility útil downstream.
- **Fix sugerido:** Q5 expected answer add explicit field: "dimensions parameter usage — capture `_get_dimensions()` (linha 88) + `_get_embedding_kwargs()` (linha 96) showing `dimensions={N}` kwarg passed to OpenAI Embeddings API (Matryoshka feature for text-embedding-3 family). Confirma que LoopScaleRag pode oferecer `EmbedderOptions.dimensions` parameter sem mudança de schema R0.2."

### EC-3: Q7 candidatos npm vagos — "ai-sdk Vercel embed" não é nome de pacote
- **Question afetada:** Q7 (TS embedding libs)
- **Família:** Method / Citation
- **Cenário:** Plano Q7 declara candidatos como "`@langchain/openai` (supavec uses), `ai-sdk` Vercel `embed`/`embedMany` (newer), direct `openai` npm client". "ai-sdk" não é nome de pacote npm — Vercel publica como `ai` (core SDK com `embed`/`embedMany` functions) + `@ai-sdk/openai` (provider sub-package). Search "ai-sdk Vercel" pode retornar zero hits OR resultados incorretos. Executor pode gastar 1+ query variant tentando descobrir o nome certo.
- **Impacto:** Q7 Fase A WebSearch budget consome 3 query variants tentando identificar pacote; Rule 9 verdict atrasa.
- **Fix sugerido:** Q7 In-Scope enumerar explicit npm candidates por nome: `ai` (Vercel core), `@ai-sdk/openai` (provider), `@langchain/openai` (langchain), `openai` (OpenAI direct — já em LoopScaleRag optionalDeps), `openai-edge` (verify deprecation status). 5 candidates explicit em vez de 3 vagos.

## SHOULD TEST

### EC-4: Q6 litellm.py SKIM pode 2x o budget se decorator stack pesado
- **Question afetada:** Q6 (provider abstraction comparison)
- **Halt-loop checkpoint sugerido:** Adicionar: "Per Q6 litellm.py SKIM (target ~40min budget per D1) — if reading time > 30 min, ABORT with partial answer captured (class signature `LiteLLMEmbeddingProvider(EmbeddingProvider)` + first method body only). Record explicitly: 'dispatch logic NOT analyzed; class signature suffices for ADR rationale 3-native-impls vs 1-universal-proxy comparison'. r2r litellm.py é 317 LoC; com decorator stack + retry logic + provider dispatch + multi-model normalization, mid-SKIM scope creep é real."

### EC-5: Q8 @xenova → @huggingface namespace transition state
- **Question afetada:** Q8 (TS local embedding libs)
- **Halt-loop checkpoint sugerido:** Adicionar: "Per Q8 — para cada candidato `@xenova/transformers` e `@huggingface/transformers`, verificar via WebFetch (a) deprecation notice em README ou package.json, (b) model loading API differences (`Xenova/all-MiniLM-L6-v2` namespace funciona em ambos? OR new package usa `huggingface/all-MiniLM-L6-v2`?), (c) bundled-vs-downloaded model strategy, (d) Node 20 engines compat declared. Sem essa verificação, Rule 9 verdict (ADOPT/REJECT/DEFER) fica em hipótese."

### EC-6: Q5 tiktoken model-to-encoding mapping
- **Question afetada:** Q5 (r2r openai.py truncation strategy)
- **Halt-loop checkpoint sugerido:** Adicionar: "Per Q5 — quando capturar tiktoken usage in `openai.py` linha ~33 (init) + utils.py `truncate_texts_to_token_limit`, também capturar o model-to-encoding mapping: para text-embedding-3-small/3-large, qual tiktoken encoding name é usado? (Provavelmente `cl100k_base` via `encoding_for_model('text-embedding-3-small')` — confirma OR refuta). Fallback strategy se modelo não-reconhecido. Essa mapping é load-bearing para R1.3 implementation: LoopScaleRag tiktoken já está em uso (R1.2 chunkers); embedder reusa mesma instância OR cria nova?"

## DOCUMENT

### EC-7: R0.2 `vector(1536)` hardcoded vs local 384-dim tension
- **Risco aceito:** Plano Q8 já flagga essa tensão — CLAUDE.md trava 1536-dim (`text-embedding-3-small`); pgvector column type é `vector(1536)` hardcoded em `src/vectorstore/schema.ts:22`. Local models como `Xenova/all-MiniLM-L6-v2` produzem 384-dim, incompatíveis com índice atual sem migration. Schema migration é OUT-OF-SCOPE para R1.3 discovery (decisão de R1.3 implementation, não da pesquisa). Discovery captura tensão como ADR rationale para 3 paths que `/to-plan r1-3-embedders` pode escolher: (a) local provider padda 384→1536 (perde semantic info), (b) novo tabela `embeddings_local` 384-dim, (c) DEFER local provider — ship só stub + openai em R1.3 MVP. Risco aceito porque é implementation decision com 3 paths claros — discovery's job é documentar evidência, não escolher.

### EC-8: Q1 reuse R1.2 Q1 cache (don't redo full investigation)
- **Risco aceito:** User hint "sem baseado nos testes de integracao já criados" reforça: R1.2 Q1 (tests corner) já confirmou r2r/py/tests/ tem ZERO tests para splitter (e provavelmente embedder) + supavec `/eval/` é Python Ragas, não TS test. R1.3 Q1 herda essa evidência. Discovery não precisa repetir 3 sub-greps paralelos do R1.2; 1 sub-grep r2r expandido (com keywords adicionais: `EmbeddingConfig|embedder|embed_chunks|test_embed|test_openai_embed`) + 0 supavec (já sabido) + 0 web (reuse Q7/Q8) suffices. Time budget Q1 ~30min, não 1h. Conclusion já antecipada: greenfield pattern (R1.1+R1.2 confirmed) — LoopScaleRag stub embedder design (deterministic seeded vector via hash(text)) é a única evidence-backed approach. Risco aceito porque cache existe e fix tornaria plan mais lento (re-investigate confirms known).

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1 (tests) | 1 | 0 | 0 | 1 (EC-8) |
| Q2 (deps r2r) | 0 | 0 | 0 | 0 |
| Q3 (deps supavec) | 1 | 1 (EC-1) | 0 | 0 |
| Q4 (tools) | 0 | 0 | 0 | 0 |
| Q5 (techniques r2r openai) | 3 | 1 (EC-2) | 1 (EC-6) | 0 |
| Q6 (techniques provider abstraction) | 1 | 0 | 1 (EC-4) | 0 |
| Q7 (prior_art network) | 1 | 1 (EC-3) | 0 | 0 |
| Q8 (prior_art local) | 2 | 0 | 1 (EC-5) | 1 (EC-7) |

**Veredicto:** DISCOVERY PLAN PRECISA DE AJUSTE

### Notas operacionais

- **EC-1, EC-2, EC-3** são 3 fixes independentes (scope, expected answer, candidate enumeration). Aplicáveis na revisão v1.0 → v1.1 sem conflito.
- **EC-4, EC-5, EC-6** são 3 halt-loop checkpoints adicionais (time-box litellm SKIM, @xenova/@huggingface verification, tiktoken model-to-encoding mapping).
- **EC-7, EC-8** são risk-acceptance — ADR/cache strategies. EC-7 é a única que pode virar input para R1.3 ADR (3 paths claros para local provider dimension handling).
- T0-style absorção: R1.3 implementation plan terá Phase 0 com R1.2 review findings (mesmo pattern de R1.2 T0 absorbing R1.1 findings).

Após absorver os 3 MUST FIX (EC-1, EC-2, EC-3) + 3 SHOULD TEST checkpoints (EC-4, EC-5, EC-6), bump do plano para v1.1 e seguir para `/discover-plan-confidence r1-3-embedders`.
