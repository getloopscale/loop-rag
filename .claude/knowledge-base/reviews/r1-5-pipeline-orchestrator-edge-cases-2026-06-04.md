# Discover Edge Case Review — r1-5-pipeline-orchestrator

Data: 2026-06-04
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-5-pipeline-orchestrator-plan.md` v1.0
Research questions analisadas: 8
Edge cases encontrados: 7 (MUST FIX: 2, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: Q1 line range `1-200` em `ingestion_service.py` deixa de fora 4 métodos load-bearing da orquestração

- **Question afetada:** Q1
- **Família:** Method / Scope
- **Cenário:** Plano declara "Read `ingestion_service.py` lines 1-200 (constructor + main entry methods)". Lines 1-200 cobrem `class IngestionService` (42), `__init__` (46), `ingest_file_ingress` (54), `create_document_info_from_file` (140), e PARCIALMENTE `_create_document_info_from_chunks` (184). **Mas a orquestração completa requer:** `parse_file` (216), `augment_document_info` (293), `embed_document` (338), `store_embeddings` (425), `finalize_ingestion` (526). Blueprint vai descrever orquestrador como "parse + create_info" e perder os passos chunk → embed → store que são exatamente o que R1.5 precisa replicar.
- **Impacto:** Q1 deliverable ("Class diagram + signature table + return-type schema") fica COM HOLES — os 4 métodos mais relevantes para R1.5 (embed, store, finalize) não entram. Recommendations para R1.5 orchestrator shape fica conjectural vs evidence-based.
- **Fix sugerido:** Mudar Q1 Fase B de "Read ingestion_service.py lines 1-200" para "Read ingestion_service.py end-to-end (957 LoC) com foco nos 6 entry methods (ingest_file_ingress, parse_file, augment_document_info, embed_document, store_embeddings, finalize_ingestion); skim outros métodos".

### EC-2: Q2 Fase B não inclui `RetrievalService.__init__` (linha 249) onde llm_provider é efetivamente ligado

- **Question afetada:** Q2
- **Família:** Method / Interpretation
- **Cenário:** Plano declara "Read retrieval_service.py:60-200 (AgentFactory definition + dependent agent constructors)". Lines 60-200 cobrem **apenas** `AgentFactory.create_agent` (67), que é static method recebendo `llm_provider` como parâmetro. **Mas** `RetrievalService.__init__` (249) é onde `llm_provider` é BOUND como atributo de instância e propagado para subsequent métodos (`search` 259, `completion` 963, `rag` 985). Sem ler 249-280, blueprint vai entender factory pattern mas perder o binding upstream — exatamente o que R1.5 precisa decidir (LlmProvider injetado no construtor da Pipeline class, OU passado a cada `.answer()` call?).
- **Impacto:** Recommendations para R1.5 LlmProvider injection point (construtor vs per-method) fica sem evidência. Q2 deliverable fica technically incompleto (mostra factory mas não consumer-binding).
- **Fix sugerido:** Estender Q2 Fase B range para "Read retrieval_service.py linhas 60-280 (AgentFactory create_agent + RetrievalService class + __init__)" e adicionar à Q2 expected answer "+ binding-point analysis (construtor vs per-call)".

## SHOULD TEST

### EC-3: Q3 supavec 1h budget tight para 897 LoC end-to-end Read de 4 controllers

- **Question afetada:** Q3
- **Halt-loop checkpoint sugerido:** Plano declara "full Read 169 + 259 + 210 + 259 = 897 LoC" dentro de supavec 1h budget. Em 1h ≈ 60 min isso é ~15 LoC/min só lendo, com zero tempo para análise/citação/blueprint-write. Adicionar checkpoint: "Antes de declarar Q3 done, se tempo gasto > 50min em controllers Read sem análise, abandonar full Read e usar Grep + targeted Read de funções específicas (`generateText`/`streamText`/`embedQuery` invocations)". Documenta fallback explícito.

### EC-4: Q4 r2r tests 1084 LoC + share 2h budget com Q1 (957+ LoC) + Q2 (220 LoC) = orçamento total apertado

- **Question afetada:** Q4 + (Q1 + Q2 conflict)
- **Halt-loop checkpoint sugerido:** Após EC-1 fix (Q1 vai ler 957 LoC end-to-end), r2r 2h budget cobre: Q1 ~957 LoC + Q2 ~220 LoC + Q4 ~1084 LoC = 2261 LoC total. Em 2h é ~19 LoC/min só leitura. Plano original `D1` declara "Stop condition — per project (mandatory): When a project's time budget is exhausted with N questions still pending, mark all remaining questions BLOCKED". Adicionar checkpoint específico: "Antes de iterar Q4, validar que Q1+Q2 consumiram ≤90min do r2r budget. Se >90min, Q4 deve declarar focused-Read de **APENAS** os 2 test functions mais representativos (não full 1084 LoC) — capturar AAA pattern + fixtures + LLM mock discriminator e parar".

### EC-5: Q2 deliverable "TypeScript-shape interface proposal" exige interpretação Python→TS que pode introduzir bias

- **Question afetada:** Q2
- **Halt-loop checkpoint sugerido:** Q2 expected answer pede "TypeScript-shape interface proposal mirroring r2r's LlmProvider API". r2r usa Python ABC + duck typing; mapeamento direto a TS interface envolve julgamento (e.g., async/await semantics, Promise typing, optional parameters). Adicionar checkpoint: "Q2 deliverable DEVE separar (a) observação verbatim do r2r API (signatures Python literais com path:line) de (b) proposta TypeScript inferida. (b) é INSPIRAÇÃO não direct-port — explicitar em Q2 section do blueprint". Previne fabricação de "este TypeScript foi copy-paste do r2r" quando na verdade é tradução interpretativa.

## DOCUMENT

### EC-6: Q3 investiga abordagem REJEITADA (Vercel AI SDK per #6) — risco de halt-loop reverter decisão por findings compelling

- **Risco aceito:** ADR D5 já cobre isso explicitamente ("Vercel AI SDK as inspiration, NOT adopted"). Mas durante `/discover-execute` o agente halt-loop pode produzir Q3 findings que façam `ai` package parecer atrativo — momentum + framing pode tentar "recommend re-evaluation". **Aceitar risco:** ADR D5 + reminder no blueprint Q3 section ("Per #6 resolved 2026-06-04, AI SDK foi rejeitado por arch consistency + citations RAG-specific; este Q3 é honest comparison NÃO re-litigation"). Acceptable porque #6 é decisão estratégica do dono já registrada em CLAUDE.md.

### EC-7: Q5 RAGAS script é Python em repo TS — sinal ambíguo (preferência supavec vs conveniência tooling)

- **Risco aceito:** `supavec/eval/evaluate_rag_with_ragas.py` é o único Python no repo TypeScript. Interpretação: (a) supavec tooling preference para Python eval, (b) RAGAS é Python-only e foi conveniência, (c) eval rodado fora do CI principal. Blueprint Q5 vai produzir lista de RAGAS metrics SEM resolver essa ambiguidade — risco minor de over-claim ("supavec prefers Python eval"). **Aceitar risco:** Q5 deliverable já é narrow (lista de metrics + reservation status para R1.5). Blueprint deve dizer "RAGAS evaluator é Python — pode ser conveniência tooling ou preference; ambíguo per discovery; out of scope rationale".

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1 (r2r ingest orchestrator) | 1 | 1 (EC-1) | 0 | 0 |
| Q2 (r2r AgentFactory + LlmProvider) | 2 | 1 (EC-2) | 1 (EC-5) | 0 |
| Q3 (supavec controllers + AI SDK) | 2 | 0 | 1 (EC-3) | 1 (EC-6) |
| Q4 (r2r integration tests) | 1 | 0 | 1 (EC-4) | 0 |
| Q5 (supavec RAGAS) | 1 | 0 | 0 | 1 (EC-7) |
| Q6 (deps comparison) | 0 | 0 | 0 | 0 |
| Q7 (OpenAI chat completions) | 0 | 0 | 0 | 0 |
| Q8 (citation extraction) | 0 | 0 | 0 | 0 |

**Veredicto:** DISCOVERY PLAN PRECISA DE AJUSTE

### Notas operacionais

- **2 MUST FIX**: EC-1 (Q1 line range incompleto — perde embed/store/finalize) + EC-2 (Q2 sem ler RetrievalService.__init__ — perde binding-point). Ambos cresce o Fase B Read scope; consome budget extra mas necessário pra deliverable funcional.
- **3 SHOULD TEST**: EC-3 (supavec budget tight com 897 LoC Read), EC-4 (r2r budget cumulative tight pós-EC-1), EC-5 (Q2 Python→TS interpretive separation). Todos viram halt-loop checkpoints.
- **2 DOCUMENT**: EC-6 (#6 re-litigation risk — já mitigado por D5), EC-7 (RAGAS Python ambiguity).
- **Coverage Matrix 5/5 corners** mantido — nenhum ajuste necessário nessa dimensão.

Após user absorver 2 MUST FIX + 3 SHOULD TEST + 2 DOCUMENT, bump plan v1.0 → v1.1 e prosseguir para `/discover-plan-confidence r1-5-pipeline-orchestrator` (esperado SHIPPABLE_WITH_CAVEATS — slice tem 8 questions e Coverage Matrix complete) + `/discover-execute`.
