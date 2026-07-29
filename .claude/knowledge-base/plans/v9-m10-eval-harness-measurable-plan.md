---
slug: v9-m10-eval-harness-measurable
target_project: theo-rag
milestone_id: M10
roadmap: ROADMAP-v9.md
created_at: 2026-07-29
version: 1.1
edge_cases_absorbed: .claude/knowledge-base/reviews/v9-m10-eval-harness-measurable-edge-cases-2026-07-29.md
goal: Fazer o harness de eval medir de verdade — corpus auto-contido, baseline commitado e gate em CI.
---

# Plano — M10: harness de eval que realmente mede

## Goal

Elevar o `eval:live` de **0 casos mensuráveis** (todos os gold IDs são template `<...>`) para
**≥ 20 casos pontuáveis num corpus auto-contido**, com baseline commitado e o tier determinístico
gateando todo PR — verificável por `pnpm --filter @usetheo/rag eval:live` sair 0 e produzir um
relatório com `recall@k` numérico numa máquina sem banco pré-populado.

## Context

O harness existe e as métricas determinísticas estão em paridade com SOTA, mas **nada é medido**:
os corpora têm 2 casos cada com gold IDs em template, o baseline nunca foi commitado e o
`eval.yml` está inativo. A issue **#183** registra a consequência — o M0 do `ROADMAP-v3.md` está
`[x]` afirmando *"proven against real pgvector"* sobre uma prova irreprodutível, e o M1 daquele
roadmap declara herdar dela.

O blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m10-eval-harness-measurable-blueprint.md` (SHIPPABLE 100) respondeu **como** as
referências resolvem isso. Este plano é a tradução para o nosso stack.

**A descoberta que mais encolheu este plano:** o `Grader` já existe
(`packages/core/src/domain/graders/types.ts`) com `gradeGroundedness` e `gradeRelevance`
binários, um `stub-grader.ts` para teste e `GraderError` tipado — e o **evaluator já o consome**
(`evaluator.ts:111`). O tier de juiz não precisa ser construído; precisa ser **estendido e
ligado**. Isto é o degrau 4 da escada de parcimônia aplicado antes de escrever uma linha.

## Baseline Context (deep review of current state)

### Files that will be touched

| Arquivo | LoC | Último sha | Por que existe hoje |
|---|---|---|---|
| `packages/core/src/domain/eval/evaluator.ts` | 160 | `769788f3` | Evaluator puro; já aceita `Grader` e acumula `faithfulnesses` (linha 111) |
| `packages/core/src/domain/eval/metrics.ts` | 77 | `f6e33987` | `recallAtK`/`precisionAtK`/`mrr`/`ndcgAtK`/`hitRateAtK`/`meanFaithfulness` |
| `packages/core/src/domain/eval/baseline.ts` | 71 | `5096cb86` | `parseBaseline` + `compareToBaseline`, hoje só sobre agregados |
| `packages/core/src/domain/eval/types.ts` | 106 | `22001875` | `EvalCase`, `EvalDataset`, `StratumMetrics`, `EvalReport` |
| `packages/core/src/domain/eval/index.ts` | 31 | `c3d80799` | Barrel do domínio de eval |
| `packages/core/eval/run-live.ts` | 112 | `5096cb86` | Runner live; injeta retriever real, **não injeta Grader** |
| `packages/core/src/domain/graders/types.ts` | — | — | Contrato `Grader` + `GraderError` |
| `packages/core/src/domain/graders/llm-grader.ts` | — | — | Prompts binários yes/no + parsing |
| `packages/core/eval/fixtures/labeled-corpus.json` | — | — | 2 casos, 2/2 gold IDs em template |
| `.github/workflows/eval.yml.reference` | — | — | Workflow inativo (sufixo `.reference`) |
| `ROADMAP-v3.md` | — | — | M0/M1 com texto que afirma prova irreprodutível (#183) |

### Current callers / dependents

Medido em 2026-07-29 (`grep -rl` em `packages/*/src` excluindo `.test.`):

| Símbolo | Chamadores de produção | Chamadores de teste/eval |
|---|---|---|
| `runEvaluation` | 3 | 9 |
| `compareToBaseline` | 2 | 5 |
| `parseBaseline` | 2 | 4 |
| `runLiveEvaluation` | **0** | 2 |

`runLiveEvaluation` sem chamador de produção é esperado: ele é o entrypoint de operador, não
código de request. Os outros três têm consumidores reais — mudanças neles são breaking.

### Domain glossary

| Termo | Definição |
|---|---|
| **qrels** | *query relevance judgments* — mapa `queryId → {docId: grau}`. O gold. |
| **gold ID** | identificador do documento relevante. Hoje vem de um banco; passará a vir do arquivo de corpus. |
| **tier determinístico** | métricas puras sobre IDs. Sem chave, sem rede, sem LLM. |
| **tier de juiz** | métricas que exigem um LLM avaliando texto (faithfulness, relevância, correctness). |
| **par sample/full** | dataset pequeno versionado + dataset grande sob demanda, mesmo formato e carregador. |
| **`Grader`** | contrato já existente em `domain/graders/types.ts`: `gradeGroundedness` + `gradeRelevance`, ambos binários. |

### Architecture boundaries affected

- **`.claude/rules/architecture.md § 2` (DIP)** — o evaluator é domínio puro; pool, embedder,
  retriever e Grader entram injetados. O carregador de corpus é **infraestrutura** (lê disco) e
  fica em `eval/`, não em `src/domain/`. A composição acontece no runner.
- **`.claude/rules/testing.md § 2`** — tier determinístico é unitário; o carregador+recuperação é
  integração; o juiz é integração gated por chave.
- **`.claude/rules/testing.md § 4.1`** — caso negativo obrigatório: consulta sem documento
  relevante.
- **Budget de arquivo:** 500 LoC (default de `architecture.md`). Nenhum arquivo tocado se
  aproxima; o maior é `evaluator.ts` com 160.

## Prior Art & Related Work

- **`.claude/knowledge-base/discoveries/blueprints/v9-m10-eval-harness-measurable-blueprint.md`**
  (SHIPPABLE 100) — 5 ADRs que este plano executa: contrato `(corpus, queries, qrels)` com
  ingestão pelo harness; escala dupla; baseline `(agregado, por-exemplo)`; gate só no tier
  determinístico; caso negativo desde o primeiro dataset.
- **`.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md`** (2026-07-10,
  SHIPPABLE 97.6) — decidiu a estrutura de dois tiers e a ADR D2 (não adotar RAGAS/DeepEval como
  dependência de runtime). Este plano **não reabre** essas decisões.
- **Referências:** `beir.py:52,66,71-77` (ingestão + retriever injetado),
  `hipporag/reproduce/dataset/sample_corpus.json` (escala dupla),
  `lightrag .../test_evaluation_offline_retrieval_check.py:83-85` (caso negativo).
- **Nenhuma skill `*-patterns` existe neste repositório** — verificado; `check_patterns_consumption`
  não tem o que casar.

## Objective

Entregar um harness cujo resultado seja reproduzível por um terceiro numa máquina limpa, com
guarda de regressão armada e gate em CI proporcional ao custo de cada tier.

## ADRs

### D1 — O carregador é infraestrutura, o evaluator continua domínio puro

**Decisão:** o carregador `(corpus, queries, qrels)` vive em `packages/core/eval/` (camada de
runner/infra) e devolve estruturas puras para o evaluator, que não ganha nenhum import de `fs`.

**Rationale:** `architecture.md § 2` — domínio não conhece disco. O `beir.py` faz o mesmo: o
`BeirEvaluator` carrega e ingere, e injeta o retriever no avaliador.

**Alternativas rejeitadas:** carregador dentro de `src/domain/eval/` (quebra DIP e torna o
evaluator não-testável sem disco); carregar no próprio evaluator via callback (indireção sem
ganho — o runner já é o lugar da composição).

### D2 — Estender o `Grader` existente em vez de criar um avaliador novo

**Decisão:** acrescentar `gradeAnswerRelevance?` (resposta-vs-pergunta, `Promise<boolean>`) e
`gradeCorrectness?` (`Promise<number>`, 1–5) ao contrato `Grader` já existente, **ambos
OPCIONAIS**, reusando `llm-grader.ts` e `stub-grader.ts`.

**Por que opcionais (EC-1, medido):** em TypeScript, acrescentar método **obrigatório** a uma
interface é breaking change para todo implementador. Medição: 12 arquivos referenciam
`gradeGroundedness`, e ao menos três definem implementações **inline** — `answer.test.ts` tem 16
ocorrências com literais como `grader: { gradeGroundedness: (...a: never[]) => Promise<boolean> }`.
Método obrigatório quebraria o typecheck em ~7 arquivos alheios ao M10. Opcional: zero quebra, e o
evaluator trata ausência como métrica não medida (`null`) — o caminho que ele já usa para
faithfulness sem Grader (`evaluator.ts:57`).

**Por que `gradeCorrectness` devolve NÚMERO e não booleano (EC-4):** a métrica agregada precisa da
**média das notas**; com booleano essa informação se perde na origem e não volta. O corte ≥ 4 fica
no evaluator, onde é configurável, não no grader.

**Rationale:** degrau 4 da escada de parcimônia — a dependência já está instalada. O contrato tem
erro tipado (`GraderError`), stub para teste sem chave, e o evaluator já o consome
(`evaluator.ts:111`). Criar um segundo mecanismo de juiz seria duplicar conhecimento (DRY) e
deixar dois caminhos divergirem.

**Alternativas rejeitadas:** módulo `judge/` novo e paralelo (duplica prompt+parsing+erro, e o
evaluator teria dois seams para a mesma coisa); adotar RAGAS (a ADR D2 do blueprint anterior já
rejeitou, com evidência nova em Q3 — os 5 avaliadores do llama-index não têm dependência externa).

### D3 — `answer relevancy` é resposta-vs-pergunta; o `gradeRelevance` atual é contexto-vs-pergunta

**Decisão:** não reaproveitar `gradeRelevance` para o `answer relevancy` do DoD; são medidas
diferentes e ganham métodos diferentes.

**Rationale:** medido no blueprint (Q7) — no `llama-index` coexistem `relevancy.py` (binário
resposta+contexto), `answer_relevancy.py` (resposta-vs-pergunta) e `context_relevancy.py`
(contexto-vs-pergunta). O nosso `gradeRelevance(question, chunks)` é o terceiro. Confundi-los
faria o relatório dizer "answer relevancy" medindo outra coisa — o modo de falha mais caro de um
harness, porque o número parece certo.

**Alternativas rejeitadas:** renomear `gradeRelevance` (quebra 2 chamadores de produção sem
ganho); usar um só método com flag (a flag vira o parâmetro que ninguém lê).

### D4 — Baseline guarda agregado **e** por-exemplo

**Decisão:** `compareToBaseline` passa a comparar os dois níveis; o arquivo de baseline ganha um
mapa `caseId → métricas`.

**Rationale:** blueprint D3, evidência `hipporag/.../qa_eval.py:47` — `(pooled, per_example)`. A
média responde "regrediu?"; o por-exemplo responde "qual consulta regrediu?". Um alarme sem
diagnóstico é desligado pela primeira pessoa que se irrita.

**Alternativas rejeitadas:** manter só agregado (é o estado atual, e é cego); guardar o relatório
bruto inteiro (cresce sem limite e polui o diff do git).

### D5 — Gate de PR apenas no tier determinístico, e isso é decisão nossa

**Decisão:** `eval.yml` roda o tier determinístico em todo PR e o tier de juiz em schedule.

**Rationale honesto:** **nenhuma referência roda eval em CI** — 0 de 14 workflows no
`llama-index`, 0 de 8 no `lightrag`, enquanto ambas rodam teste nesses mesmos workflows. Não há
precedente a invocar. O que a medição sustenta é a *separação*: o tier determinístico não tem
chave nem não-determinismo, então gateá-lo é barato; o juiz herda os dois problemas que
plausivelmente afastaram as referências.

**Alternativas rejeitadas:** gatear os dois tiers em PR (importa não-determinismo de LLM para o
caminho crítico; a primeira falha espúria faz alguém desligar o gate); não gatear nada (é o estado
atual — o eval existe e nada o executa).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `pg` | `^8.13.0` | npm | Pool que `ingestCorpus` (T1.2) usa para escrever o corpus; já é a dependência de persistência do core |
| `vitest` | `^4.0.0` | npm | Runner dos testes de T1.1–T3.2, via `vitest.contract.config.ts` e `vitest.integration.config.ts` |
| `tsx` | `^4.19.0` | npm | Executa `run-live.ts` — já é como `eval` e `eval:live` rodam hoje |
| `zod` | `^3.25.0` | npm | Validação do schema de `(corpus, queries, qrels)` em T1.1; já usada em todo o contrato do core |

### New — none

**Nenhuma dependência nova é adicionada por este milestone.** Isto não é acaso, é o resultado da
escada de parcimônia (degrau 4) aplicada antes de escrever o plano:

- **Tier de juiz** → reusa `Grader`/`llm-grader`/`stub-grader`, que já existem
  (`packages/core/src/domain/graders/`). Confirmado pelo blueprint Q3: os cinco avaliadores do
  `llama-index` também não têm dependência externa — se um harness maduro não precisa, nós também
  não.
- **RAGAS / DeepEval** → **rejeitados como dependência de runtime**, decisão herdada da ADR D2 de
  `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md` e reconfirmada com evidência nova: `ragas` aparece **0 vezes** em
  `.claude/knowledge-base/references/r2r/py/pyproject.toml`, embora o r2r use RAGAS em cookbook.
- **Carregador de dataset** → JSON puro pela stdlib (degrau 2). O `GenericDataLoader` do BEIR não
  tem equivalente TS, e escrever ~40 linhas de leitura de JSON é mais barato e mais legível que
  adotar um port.
- **Fake retriever do teste offline** (EC-2) → o port tem **um método**; um literal no próprio
  arquivo de teste resolve. Nenhuma biblioteca de mock entra.

### CVE posture

Sem dependência nova, a superfície de CVE deste milestone é **a mesma de antes**. O
`/deps-audit` roda contra os manifestos existentes; qualquer achado é dívida pré-existente, não
introduzida aqui.

## Drawbacks & Risks

| # | Risco | Severidade | Mitigação | Dono |
|---|---|---|---|---|
| R1 | O corpus versionado cresce e polui clones | MÉDIA | Par `sample` fica em KB; o dataset completo é buscado sob demanda e entra no `.gitignore` (D2 do blueprint) | implementador |
| R2 | O tier de juiz consome tokens e o custo escapa | MÉDIA | Fora do gate de PR (D5); o DoD exige métrica de custo por execução, então o gasto é observável antes de virar fatura | implementador |
| R3 | Estender o contrato `Grader` quebra **12 arquivos**, incluindo ~7 com implementações inline em teste | ALTA | **Corrigido pelo EC-1:** os métodos novos são **opcionais**, então nenhum implementador existente quebra. A mitigação original (atualizar `stub-grader.ts`) era insuficiente — não alcança os literais inline de `answer.test.ts` | implementador |
| R4 | Um golden set curado por quem escreve o código herda o viés de quem o escreve | MÉDIA | O corpus vem de fonte pública (nfcorpus no M11); no M10 o corpus é da nossa própria documentação, e isso fica **declarado no relatório** em vez de implícito | implementador |
| R5 | `eval.yml` sai de `.reference` e passa a poder quebrar PR | MÉDIA | Só o tier determinístico, que é puro e sem rede; e o primeiro run é observado antes de virar `required` no branch protection | implementador |

## Unresolved Questions

- Qual corpus usar no M10 — nossa documentação ou um subconjunto de nfcorpus? A escolha muda o
  risco R4 (viés de golden set curado por quem escreve o código). **Proposta deste plano:** usar a
  nossa documentação no M10, porque o M10 é sobre o *mecanismo*, e trazer nfcorpus no M11, que é
  sobre *comparabilidade externa*. Registrada aqui, e não decidida em silêncio, para o `/review`
  poder contestar.
- De onde buscar o dataset completo? Depende da resposta acima. **Não bloqueia o M10:** o par
  `sample` basta para o gate, e o carregador é o mesmo nas duas escalas (ADR D2 do blueprint).

## Dependency Graph

```
T1.1 (contrato do dataset: corpus+queries+qrels)
  └─> T1.2 (carregador + ingestão)  ──┐
  └─> T2.1 (estender Grader)          ├─> T3.1 (runner live wire-up)
                                      │      └─> T3.2 (baseline por-exemplo)
T1.3 (teste offline c/ caso negativo) ┘             └─> T4.1 (eval.yml gate)
                                                          └─> T4.2 (corrigir ROADMAP-v3 / #183)
```

Fase 1 e Fase 2 podem correr em paralelo — tocam arquivos disjuntos.

## Phase 1: Dataset auto-contido

### T1.1 — Contrato `(corpus, queries, qrels)`

#### Objective
Declarar os três tipos e o formato em disco, com o gold ID nascendo no corpus.

#### Why this step (action + reasoning)
**Ação:** acrescentar `EvalCorpus`, `EvalQueries` e `EvalQrels` a `types.ts` e um schema de
arquivo.
**Raciocínio:** o blueprint (Q6) mostrou que o gold ID do `beir.py:72` vem de `corpus.items()` e
viaja no `metadata.doc_id` até o resultado. É a propriedade que torna o benchmark reproduzível —
e é exatamente a que falta hoje, onde o gold aponta para IDs de um banco (`<replace-with-doc-id>`).
Sem o contrato primeiro, o carregador de T1.2 não tem alvo.

#### Evidence
`packages/core/eval/fixtures/labeled-corpus.json` — 2/2 gold IDs em template.
`.claude/knowledge-base/references/llama-index/.../benchmarks/beir.py:66,71-72`.

#### Files to edit
- `packages/core/src/domain/eval/types.ts` (existente, 106 LoC)
- `packages/core/eval/fixtures/v1/corpus.json` (NEW)
- `packages/core/eval/fixtures/v1/queries.json` (NEW)
- `packages/core/eval/fixtures/v1/qrels.json` (NEW)

#### Deep file dependency analysis
`types.ts` é importado pelo barrel `index.ts:31` e por `evaluator.ts`. Os tipos novos são
**aditivos** — nenhum tipo existente muda de forma, então os 3 chamadores de produção de
`runEvaluation` não são afetados.

#### TDD
`test_qrels_gold_id_resolve_no_corpus`: dado corpus + qrels, todo `docId` citado em qrels existe
no corpus. **RED** primeiro — o fixture atual falha porque `<replace-with-doc-id>` não está no
corpus.
`test_dataset_rejeita_gold_em_template`: um qrel com valor casando `/^<.*>$/` é rejeitado com erro
tipado. Este é o teste de regressão da #183: sem ele, o defeito volta pela mesma porta.

#### Concurrency tests
(none — single-threaded)
Parsing de JSON puro; nenhum estado compartilhado, nenhum I/O concorrente.
#### Acceptance Criteria
- `qrels.json` tem ≥ 20 pares `(queryId, docId)` e **≥ 1 consulta sem nenhum docId** (caso negativo, D5 do blueprint).
- Zero gold IDs casando `/^<.*>$/`.
- `corpus.json` + `queries.json` + `qrels.json` somam < 200 KB.

#### DoD
`pnpm --filter @usetheo/rag test` verde; `npx tsc --noEmit -p packages/core/tsconfig.contract.json` limpo.

### T1.2 — Carregador que ingere o próprio corpus

#### Objective
Carregar os três arquivos e ingerir o corpus em pgvector antes de medir.

#### Why this step (action + reasoning)
**Ação:** escrever `loadEvalDataset(dir)` + `ingestCorpus(pool, corpus)` em `packages/core/eval/`.
**Raciocínio:** é o passo que troca "exige banco pré-populado" por "roda em máquina limpa" — a
causa-raiz da #183. Fica em `eval/` e não em `src/domain/` porque lê disco e escreve no banco:
`architecture.md § 2` mantém o domínio puro, e o `beir.py:71-77` faz a mesma separação (carrega,
ingere, injeta o retriever no avaliador).

#### Evidence
`.claude/knowledge-base/references/llama-index/.../benchmarks/beir.py:71-77`.

#### Files to edit
- `packages/core/eval/dataset-loader.ts` (NEW)
- `packages/core/eval/dataset-loader.test.ts` (NEW)

#### Deep file dependency analysis
Novo módulo sem chamadores hoje. Será consumido por `run-live.ts` (T3.1). Não é exportado no
`package.json` `exports` — é ferramenta de eval, não API pública, então não amplia a superfície
publicada (e não vira órfão para o D1 do `/code-quality`, porque terá chamador).

#### TDD
`test_carregador_ingere_corpus_e_gold_resolve`: após `ingestCorpus`, uma busca pelo texto de um
doc do corpus devolve o `docId` exato que os qrels citam.
`test_carregador_falha_claro_quando_qrel_aponta_doc_inexistente`: erro tipado nomeando o `docId`
órfão — caso negativo por `testing.md § 4.1`.
**(EC-8)** `test_ingest_rejeita_doc_com_texto_vazio` — string vazia gera vetor degenerado que
"casa" com tudo e envenena o `recall@k`.

#### Failure scenarios
| Dependência | Modo de falha | Como o teste reproduz | Comportamento esperado |
|---|---|---|---|
| pgvector | conexão recusada | pool apontando para porta fechada | erro tipado citando `THEORAG_PG_URI`, não `ECONNREFUSED` cru |
| disco | arquivo de corpus ausente | dir sem `corpus.json` | erro tipado nomeando o arquivo esperado |

#### Concurrency tests
(none — single-threaded)
A ingestão é sequencial por desenho. A idempotência (EC-3) vem de `ON CONFLICT DO NOTHING`
no banco, não de sincronização no processo — então duas execuções simultâneas convergem sem
precisar de lock nosso.

#### Acceptance Criteria
- `loadEvalDataset` devolve as três estruturas.
- **(EC-3) `ingestCorpus` é idempotente POR MECANISMO, não por afirmação:** o `document_id` é
  derivado deterministicamente do id do corpus (`eval:{datasetId}:{corpusId}`) e a inserção usa
  `ON CONFLICT DO NOTHING`. A ingestão acontece numa `collection` de id fixo, própria do eval.
  **Por que a coleção isolada importa:** o commit `db4adcd3` desta semana corrigiu lanes de
  integração que se destruíam por compartilhar o mesmo Postgres; o eval passa a ser um terceiro
  escritor nas mesmas tabelas. Sem isolamento, ou o eval quebra as lanes, ou elas quebram o
  baseline — e um corpus duplicado produz `recall@k` inflado, que é um número errado com cara de
  certo.
- Todo `docId` de qrels resolve para um documento ingerido.

#### DoD
`pnpm --filter @usetheo/rag test:integration` verde com pgvector de pé.

### T1.3 — Teste offline de recuperação com caso negativo

#### Objective
Cobrir a junção recuperar+pontuar sem exigir infraestrutura.

#### Why this step (action + reasoning)
**Ação:** teste que monta corpus temporário, roda recuperação e asserta ranking, agregado **e**
contador de consultas sem acerto.
**Raciocínio:** hoje não temos nenhum teste de recuperação que rode sem banco — o `eval:live`
exige pgvector pré-populado. O `lightrag` (Q2) mostra que dá para cobrir a fronteira com
`tempfile`, e é o único dos três que exercita o caso negativo
(`test_evaluation_offline_retrieval_check.py:83-85`, `no_hit_queries == 1`).

#### Evidence
`.claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py:47,49,83-85`.

#### Files to edit
- `packages/core/tests/contract/eval-offline-retrieval.contract.test.ts` (NEW — cai no glob `tests/contract/**/*.test.ts` de `vitest.contract.config.ts:12`)
- **(EC-2)** o mesmo arquivo define um **fake retriever local**. Medido: os três retrievers do repositório (`vector-retriever.ts`, `keyword-retriever.ts`, `hybrid-retriever.ts`) constroem SQL e exigem pool — não existe retriever em memória. O port é de uma linha (`retrieve(params): Promise<ScoredChunk[]>`, `packages/core/src/domain/retrievers/types.ts:31`), então um fake que ordena por substring basta. Sem isto a task é **impossível como escrita**, e a descoberta cairia no meio do `/implement`.

#### Deep file dependency analysis
Consome `loadEvalDataset` (T1.2) e as métricas existentes. Sem chamadores.

#### TDD
`test_recall_1_quando_gold_esta_no_topo`; `test_recall_0_e_no_hit_incrementado_quando_nao_ha_gold`.

#### Concurrency tests
(none — single-threaded)
Fake retriever em memória, sem I/O.

#### Acceptance Criteria
Roda sem `THEORAG_PG_URI` e sem chave. `no_hit_queries` é reportado.

#### DoD
`pnpm --filter @usetheo/rag test` verde sem nenhuma variável de ambiente.

## Phase 2: Tier de juiz

### T2.1 — Estender o `Grader` com answer-relevance e correctness

#### Objective
Acrescentar as duas medidas que faltam, sem tocar nas duas que existem.

#### Why this step (action + reasoning)
**Ação:** `gradeAnswerRelevance` (binário) e `gradeCorrectness` (1–5) no contrato `Grader`,
implementados em `llm-grader.ts` e `stub-grader.ts`.
**Raciocínio:** o contrato já existe com erro tipado e stub, e o evaluator já o consome
(`evaluator.ts:111`) — construir um módulo de juiz novo duplicaria prompt, parsing e erro (DRY) e
daria ao evaluator dois seams para a mesma coisa. O `gradeRelevance` atual **não** serve para
answer-relevance: ele compara contexto-vs-pergunta, e a medida do DoD é resposta-vs-pergunta
(ADR D3, evidência Q7).

#### Evidence
`packages/core/src/domain/graders/types.ts` (contrato atual);
`.claude/knowledge-base/references/llama-index/.../evaluation/answer_relevancy.py:22` (formato
`[RESULT] <int>`); `.../correctness.py:29-41` (escala 1–5, corte ≥ 4).

#### Files to edit
- `packages/core/src/domain/graders/types.ts`
- `packages/core/src/domain/graders/llm-grader.ts`
- `packages/core/src/domain/graders/stub-grader.ts`
- `packages/core/src/domain/graders/llm-grader.test.ts`

#### Deep file dependency analysis
`Grader` tem **2 chamadores de produção** (`grader-selection.ts` e o pipeline de answers).
Métodos novos são aditivos — nenhuma assinatura existente muda. O `stub-grader.ts` precisa
implementá-los no mesmo commit, senão os testes que injetam o stub quebram por interface
incompleta (R3).

#### TDD
`test_answer_relevance_extrai_int_de_RESULT`; `test_correctness_reprova_abaixo_de_4`;
`test_grader_error_quando_resposta_nao_parseavel` (caso negativo — erro tipado, não `NaN`).
**RED antes:** os três falham porque os métodos não existem.

#### Concurrency tests
(none — single-threaded)
Cada `grade*` é uma chamada isolada, sem estado entre elas. A resiliência da chamada externa
(breaker, retry, deadline) é escopo do M3, não deste milestone.
#### Failure scenarios
| Dependência | Modo de falha | Como o teste reproduz | Comportamento esperado |
|---|---|---|---|
| provider LLM | resposta não parseável | stub devolvendo texto livre | `GraderError` nomeando a métrica, nunca `NaN` ou `0` silencioso |
| provider LLM | timeout | provider falso que rejeita | erro propaga; o eval marca o caso como `errored`, não como reprovado |

#### Acceptance Criteria
Os 2 métodos novos existem no contrato, no LLM grader e no stub. Os 2 chamadores de produção
compilam sem mudança.

#### DoD
`pnpm --filter @usetheo/rag test` verde; `test:type` limpo.

## Phase 3: Runner e baseline

### T3.1 — `run-live` injeta Grader e usa o carregador

#### Objective
Ligar as duas fases no runner.

#### Why this step (action + reasoning)
**Ação:** `runLiveEvaluation` passa a receber `Grader` opcional e a carregar via
`loadEvalDataset`.
**Raciocínio:** o evaluator já sabe usar Grader; o runner é o único que não injeta um. É wiring,
não lógica nova — e sem ele o tier de juiz existe e nada o executa, que é exatamente o defeito da
#183 numa forma nova.

#### Evidence
`packages/core/eval/run-live.ts:48` — `runLiveEvaluation(retriever, dataset)` sem grader.

#### Files to edit
- `packages/core/eval/run-live.ts`
- `packages/core/eval/run-live.test.ts` (NEW)

#### Deep file dependency analysis
`runLiveEvaluation` tem 0 chamadores de produção e 2 de teste. Parâmetro novo é **opcional**, então
os 2 continuam compilando.

#### TDD
`test_runner_sem_grader_reporta_faithfulness_null`; `test_runner_com_grader_stub_reporta_numero`.
**(EC-6)** `test_query_sem_gold_conta_em_no_hit_e_nao_em_errored` — o caso negativo é resultado
esperado, não falha; misturá-lo com `errored` corrompe as duas contagens.
**(EC-7)** `test_runner_com_dataset_vazio_falha_claro` — erro tipado, não um relatório com
`recall@k = 0`. Relatório vazio que passa por "medição ruim" é a mesma classe de defeito da #183.

#### Concurrency tests
(none — single-threaded)
O runner avalia os casos em sequência. Paralelizá-los seria otimização sem medida prévia, que
o v9 declara fora de escopo.

#### Acceptance Criteria
`pnpm --filter @usetheo/rag eval:live` sai 0 e imprime `recall@k` numérico.

#### DoD
Execução real registrada, com o relatório anexado ao log de implementação.

### T3.2 — Baseline por-exemplo

#### Objective
`compareToBaseline` aponta **qual** caso regrediu.

#### Why this step (action + reasoning)
**Ação:** estender o formato do baseline com `perCase` e a comparação para reportar deltas por caso.
**Raciocínio:** ADR D4 — a média responde "regrediu?", o por-exemplo responde "qual". Um gate que
só grita é desligado.

#### Evidence
`.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/qa_eval.py:47` —
`(pooled_eval_results, example_eval_results)`.

#### Files to edit
- `packages/core/src/domain/eval/baseline.ts`
- `packages/core/src/domain/eval/baseline.test.ts`
- `packages/core/eval/baselines/eval-baseline.json` (NEW — commitado)

#### Deep file dependency analysis
`compareToBaseline` e `parseBaseline` têm 2 chamadores de produção cada. O campo `perCase` é
**opcional** no parse, então baselines antigos continuam parseando.

#### TDD
`test_compare_aponta_caso_que_regrediu`; `test_parse_aceita_baseline_sem_perCase` (retro-compat).
**(EC-5)** `test_compare_ignora_caso_ausente_no_dataset_atual` — caso removido do golden set é
reportado como *removido*, nunca contado como regressão; senão, apagar uma pergunta ruim aparece
como queda de qualidade.

#### Concurrency tests
(none — single-threaded)
Leitura e comparação de JSON em memória.

#### Acceptance Criteria
`eval-baseline.json` commitado a partir de execução real; comparação nomeia o caso.

#### DoD
`pnpm --filter @usetheo/rag test` verde.

## Phase 4: CI e fechamento da #183

### T4.1 — `eval.yml` vira gate

#### Objective
Determinístico em todo PR; juiz agendado.

#### Why this step (action + reasoning)
**Ação:** renomear `eval.yml.reference` → `eval.yml`, com dois jobs.
**Raciocínio:** ADR D5. O tier determinístico não tem chave nem não-determinismo; o de juiz tem os
dois, e foi o que plausivelmente afastou o eval do CI nas referências (0/14 e 0/8).

#### Evidence
Contagens do blueprint Q4.

#### Files to edit
- `.github/workflows/eval.yml` (renomeado de `.reference`)

#### TDD
Teste de contrato que asserta: o job determinístico **não** referencia secret de LLM, e o job de
juiz **não** dispara em `pull_request`. Sem isso, um refactor futuro reintroduz o custo no caminho
crítico sem ninguém notar.

#### Concurrency tests
(none — single-threaded)
Edição de YAML de workflow; nenhum código concorrente.

#### Acceptance Criteria
`actionlint` limpo; job determinístico verde no PR.

#### DoD
Run real observado antes de virar `required`.

### T4.2 — Corrigir o texto do M0/M1 do `ROADMAP-v3.md` e fechar a #183

#### Objective
O roadmap passa a descrever o que existe.

#### Why this step (action + reasoning)
**Ação:** editar o DoD do M0 e a dependência declarada do M1; comentar e fechar a #183 com
evidência.
**Raciocínio:** um milestone `[x]` afirmando prova irreprodutível é confiança falsa, e o M1
declara herdar dela. Corrigir o texto é parte do milestone, não zelo — sem isso o M10 entrega o
mecanismo e deixa a afirmação errada de pé.

#### Files to edit
- `ROADMAP-v3.md`

#### Concurrency tests
(none — single-threaded)
Edição de texto de roadmap e fechamento de issue.

#### Acceptance Criteria
O DoD do M0 descreve a prova que de fato existe; a #183 é fechada com link para o baseline
commitado.

#### DoD
Issue fechada com evidência.

## Coverage Matrix

| Requisito (DoD do M10 no ROADMAP-v9) | Task(s) |
|---|---|
| Golden set auto-contido `(corpus, queries, qrels)`, harness ingere o próprio corpus, nenhum gold em template | T1.1, T1.2 |
| Tier de juiz sobre o provider seam existente, sem dependência nova | T2.1, T3.1 |
| `baselines/eval-baseline.json` commitado a partir de execução real | T3.2 |
| `eval.yml` vira gate: determinístico em PR, juiz agendado | T4.1 |
| Texto do M0/M1 de `ROADMAP-v3.md` corrigido (fecha #183) | T4.2 |
| Wiring triad: runner no CI, teste de integração contra pgvector, métrica de runtime do eval | T1.2 (integração), T3.1 (runner), T4.1 (CI + métrica de duração/custo) |

**Cobertura: 6/6 = 100%.**

## Global Definition of Done

- [ ] `pnpm -r test` verde.
- [ ] `pnpm -r typecheck` limpo.
- [ ] `pnpm -r lint` sem erros.
- [ ] `pnpm --filter @usetheo/rag eval:live` sai 0 **numa máquina sem banco pré-populado** e produz `recall@k` numérico sobre ≥ 20 casos.
- [ ] `eval-baseline.json` commitado, gerado por execução real (não à mão).
- [ ] Nenhum arquivo tocado excede 500 LoC (`architecture.md`).
- [ ] CHANGELOG `[Unreleased]` atualizado.
- [ ] `/code-quality` ∉ {FAIL_HARD, INVALID}.
- [ ] Passe de cenários de falha: pgvector fora do ar e resposta de juiz não-parseável produzem erro tipado, não número silencioso.

## Failure scenarios (I/O externo)

| Dependência | Modo de falha | Reprodução no teste | Comportamento esperado |
|---|---|---|---|
| pgvector | conexão recusada | pool para porta fechada | erro tipado citando `THEORAG_PG_URI` |
| pgvector | corpus parcialmente ingerido | interromper `ingestCorpus` no meio | idempotência: re-rodar completa, não duplica |
| provider LLM | resposta não parseável | stub com texto livre | `GraderError` nomeando a métrica |
| provider LLM | timeout / 5xx | provider falso que rejeita | caso marcado `errored`, distinto de "reprovado" |
| disco | `corpus.json` ausente | dir vazio | erro tipado nomeando o arquivo |

## Final Phase: Integration Validation

Executar, nesta ordem, e anexar a saída ao log de implementação:

1. `pnpm -r --workspace-concurrency=1 test`
2. `pnpm -r typecheck && pnpm -r lint`
3. `docker compose up -d pgvector && pnpm --filter @usetheo/rag test:integration`
4. `pnpm --filter @usetheo/rag eval:live` — **com o banco zerado**, para provar a reprodutibilidade
5. Passe de caos: derrubar o pgvector no meio de (4) e confirmar erro tipado

O plano não está completo até os cinco passarem.
