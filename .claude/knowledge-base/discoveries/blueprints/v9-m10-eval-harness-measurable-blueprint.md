# Blueprint: o que torna um harness de eval reprodutível e executável em CI

**Slug:** `v9-m10-eval-harness-measurable`
**Discovery plan:** `.claude/knowledge-base/discoveries/plans/v9-m10-eval-harness-measurable-plan.md` (v1.1, SHIPPABLE 100)
**Executed:** 2026-07-29
**References investigated:** `llama-index` (primário), `hipporag` e `lightrag` (prática aplicada), `r2r` (confirmação pontual da ADR D2 anterior)

## Context

O M10 existe porque o harness de eval do theo-rag **não mede**: os três corpora de eval-live
têm 2 casos cada e **todos os gold IDs são template `<...>`**, o baseline nunca foi commitado
e o `eval.yml` está inativo (issue #183). As métricas determinísticas, essas, já estão em
paridade com SOTA.

O `eval-harness-blueprint.md` (2026-07-10) já respondeu **estrutura de dois tiers**,
**build-vs-buy** e **formato de golden set**. Este blueprint responde só o que ficou aberto:
**como um resultado de eval se torna reprodutível por um terceiro e executável em CI.**

## Objective

Entregar, para cada mecanismo observado: (a) o mecanismo com `file:line`, (b) o custo que ele
impõe, (c) se é aplicável ao stack TS + pgvector — ou a recusa justificada.

## Coverage Corner 1 — Integration Tests

### Q1 — Como o `llama-index` testa métricas de recuperação sem LLM e sem chave

**Mecanismo.** `@pytest.mark.parametrize` puro sobre tuplas
`(expected_ids, retrieved_ids, use_granular, expected_result)`; um caso de teste por métrica
(`test_hit_rate:24`, `test_mrr:54`, `test_precision:81`, `test_recall:107` em
`.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py`).

**Há mock?** **Não.** Um `grep` por `mock|patch` no arquivo devolve zero — só o decorador
`parametrize`. A métrica é função pura sobre duas listas de IDs, então não há o que injetar.

**Forma da asserção:** entrada = duas listas de IDs + flag de granularidade; saída esperada =
um float literal na própria tabela do `parametrize`. Fixture e esperado vivem lado a lado, na
mesma linha.

**Custo:** zero. Sem chave, sem rede, sem serviço.

**Aplicável ao nosso stack:** **sim, e já é o que fazemos** — `metrics.test.ts` tem 22 testes
sem mock. Q1 confirma que estamos alinhados com a referência, não que temos algo a mudar.

### Q2 — O que o teste offline do `lightrag` cobre que um teste de métrica não cobre

**Mecanismo.** `.claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py`
monta um corpus em `tempfile` (linha 1) e roda o caminho de recuperação inteiro contra ele,
com `unittest`. Asserta o **ranking**, não só o número: `results[0].ranked[0] == "alpha.md"`
(linha 47), e o agregado `summary["average_recall_at_k"] == 1.0` (linha 49).

**A fronteira que ele cobre e o teste de métrica não:** a **junção** entre recuperar e pontuar.
Um teste de métrica prova que `recall@k` computa certo dado `(retrieved, expected)`; este prova
que o pipeline **produz** o `retrieved` certo a partir de um corpus real em disco.

**O achado que mais importa — ele testa o caso NEGATIVO.** Linhas 83-85 asseguram
`results[0].ranked == []`, `average_recall_at_k == 0.0` e `no_hit_queries == 1`. Ou seja, uma
consulta sem documento relevante é exercitada explicitamente, e o harness tem um contador
dedicado a isso. É exatamente o que `.claude/rules/testing.md § 4.1` chama de caso negativo — e
é o que falta num harness que só mede caminho feliz.

**Custo:** um diretório temporário por teste. Sem chave, sem serviço.

**Aplicável:** **sim, e é a lacuna real do nosso tier offline.** Hoje não temos equivalente:
nosso `eval:live` exige pgvector com documentos pré-ingeridos, então não há teste de
recuperação que rode sem infraestrutura.

## Coverage Corner 2 — Dependencies

### Q3 — O tier de juiz puxa dependência? A ADR D2 anterior segue válida?

**Medição direta dos cinco avaliadores** em
`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/`:

| Arquivo | Imports não-stdlib |
|---|---|
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py:8` | só `llama_index.core.*` |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/correctness.py:6-7` | só `llama_index.core.*` |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/relevancy.py:8` | só `llama_index.core.*` |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/answer_relevancy.py:9-13` | só `llama_index.core.*` |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/context_relevancy.py` | só `llama_index.core.*` |

Fora isso: `asyncio`, `typing`, `re`. **Nenhuma dependência externa** para o tier de juiz — ele
é prompt + parsing sobre o cliente de LLM que o projeto já tem.

**`ragas` em `.claude/knowledge-base/references/r2r/py/pyproject.toml`: contagem = 0.**

**Veredito:** a ADR D2 do blueprint anterior — não adotar RAGAS/DeepEval como dependência de
runtime — **segue válida e agora tem uma segunda evidência independente**: além de o r2r não
declarar RAGAS, o harness maduro implementa os cinco avaliadores sem dependência alguma. Se o
llama-index precisasse de uma lib de juiz, ela apareceria aqui.

**Aplicável:** sim. Confirma que os ~3 prompts sobre o nosso provider seam são o caminho, não
um atalho.

## Coverage Corner 3 — Tools

### Q4 — Alguma referência roda eval em CI? (o negativo é a resposta)

**Medido em 2026-07-29:**

| Projeto | Workflows citando `eval` | Workflows citando `pytest`/`test` |
|---|---|---|
| `llama-index` (`.github/workflows/`) | **0** | 14 |
| `lightrag` (`.github/workflows/`) | **0** | 8 |

A segunda coluna é o que dá peso à primeira: **não é que essas equipes não tenham CI** — elas
têm 14 e 8 workflows rodando teste. Elas rodam CI **e excluem eval dele**.

**O que isso significa para o M10, dito sem suavizar:** a decisão de gatear PR em eval seria
**nossa**, sem precedente nas referências. Não temos como apresentá-la como prática emprestada.

**Leitura honesta da causa provável (inferência, não medição):** o eval de ambas depende de
chave de LLM e de dataset grande — os 42 MB do Q5. Custo e não-determinismo explicam a
exclusão sem que ninguém precise ter decidido "eval não importa".

**Consequência de desenho para nós:** o tier **determinístico** não tem nenhum dos dois
problemas — sem chave, função pura — então gateá-lo em PR é defensável e barato. O tier de
**juiz** herda exatamente os problemas que afastaram as referências, e por isso deve ficar
fora do caminho crítico do PR. A separação que o DoD do M10 já previa passa a ter evidência.

### Q5 — O que o `reproduce/` do `hipporag` embala

`.claude/knowledge-base/references/hipporag/reproduce/README.md` tem **0 linhas** — a evidência
está no diretório (EC-3 do edge-case review antecipou isto).

`.claude/knowledge-base/references/hipporag/reproduce/dataset` — 8 arquivos, **42 MB**:

| Arquivo | Tamanho |
|---|---|
| `hotpotqa_corpus.json` / `hotpotqa.json` | 6,4 MB / 8,2 MB |
| `2wikimultihopqa_corpus.json` / `2wikimultihopqa.json` | 3,1 MB / 6,5 MB |
| `musique_corpus.json` / `musique.json` | 6,2 MB / 12,5 MB |
| **`sample_corpus.json` / `sample.json`** | **1,6 KB / 747 B** |

**Shape.** O corpus é uma lista de `{idx, title, text}`; as queries são
`{_id, question, answer, supporting_facts}` — o gold vem em `supporting_facts`, pares
`[título, índice_de_sentença]`.

**O achado que decide o desenho do M10:** eles versionam **um par `sample` minúsculo ao lado
de cada dataset grande**. O mesmo formato, o mesmo carregador, duas escalas. É o que permite um
smoke rápido no mesmo caminho de código que a execução real — sem um modo especial de teste,
que é onde harnesses costumam divergir da produção.

**Custo:** 42 MB versionados no git. O par `sample` custa 2,4 KB.

**Aplicável:** **sim, com adaptação.** Versionar 42 MB não se justifica para nós; versionar o
par pequeno e **buscar o grande sob demanda** entrega o mesmo benefício. Note que o corpus
deles é auto-contido: o gold aponta para conteúdo do próprio arquivo, não para IDs de um banco.
É precisamente o oposto dos nossos `<replace-with-doc-id>`.

## Coverage Corner 4 — Techniques

### Q6 — Como o `BeirEvaluator` ingere o próprio corpus, e onde nasce o gold ID

Em `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py`:

1. **Carrega os três juntos** (linha 66): `corpus, queries, qrels = GenericDataLoader(...).load(split="test")`.
2. **Constrói documentos a partir do corpus** (linhas 71-75): para cada `id, val` em `corpus`,
   cria `Document(text=val["text"], metadata={"title": ..., "doc_id": id})`. **O `doc_id` é o
   ID do corpus**, não um ID gerado na ingestão.
3. **Injeta o retriever** (linha 77): `retriever = create_retriever(documents)` — e a assinatura
   (linha 52) é `create_retriever: Callable[[List[Document]], BaseRetriever]`. O harness não
   sabe qual retriever é; ele recebe uma fábrica.
4. **Recupera e mapeia de volta ao ID do corpus** (linhas 84-93):
   `results[key] = {node.node.metadata["doc_id"]: node.score ...}`.
5. **Pontua contra qrels** (linha 95): `EvaluateRetrieval.evaluate(qrels, results, metrics_k_values)`.

**Onde nasce o gold ID — a resposta que o M10 precisava.** Ele nasce **no arquivo de corpus** e
é *carregado junto* com o documento até o resultado. Nunca é gerado pela ingestão. É por isso
que o benchmark roda em qualquer máquina: o ID não depende de estado prévio de banco nenhum.

**Custo:** o corpus precisa ser ingerido a cada execução (linha 77 reconstrói o retriever).
Para nfcorpus (~3,6k docs) isso é aceitável; para milhões, não.

**Aplicável:** **sim, e o passo 3 é DIP puro** — casa com `.claude/rules/architecture.md § 2`.
Nosso `runLiveEvaluation(retriever, dataset)` já recebe o retriever injetado; falta a ingestão
do corpus antes da medição e o carregamento do gold a partir do arquivo.

### Q7 — Forma dos prompts de juiz e do parsing (e qual dos três "relevancy" é o nosso)

**Os três avaliadores de relevância medem coisas diferentes** — EC-2 estava certo em exigir a
distinção:

| Arquivo | O que compara | Forma |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/relevancy.py` | resposta+contexto vs pergunta | `"You have two options to answer. Either YES/ NO."` — binário |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/answer_relevancy.py:15` | **resposta vs pergunta** | passo a passo, com `[RESULT]` + inteiro |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/context_relevancy.py` | **contexto recuperado vs pergunta** | passo a passo, com `[RESULT]` + inteiro |

**O `answer relevancy` do DoD do M10 corresponde a `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/answer_relevancy.py`.** O blueprint anterior
citara `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/relevancy.py`, que é o binário resposta+contexto — outra coisa. A ambiguidade está
resolvida e nomeada.

**Faithfulness** (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py:16-30`): prompt pede literalmente `"You need to answer with
either YES or NO"`, com exemplos few-shot embutidos (a torta de maçã). Parsing na linha 187:
`if "yes" in raw_response_txt.lower(): passing = True`, e `score = 1.0 if passing else 0.0`
(linha 199). **Substring, não igualdade** — tolerante a "Yes, because…".

**Correctness** (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/correctness.py:29-41`): escala **1 a 5** declarada no prompt, com âncoras
explícitas ("1 se a resposta não é relevante"; "2-3 se relevante mas contém erro"; "4-5 se
relevante e correta"). Instrui `"return your response in a line with only the score"` e usa
`default_parser` (linha 7).

**Answer relevancy** (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/answer_relevancy.py:22`): exige formato
`'[RESULT] followed by the integer number'` e tem `_default_parser_function` (linha 31)
próprio, com `re`.

**Padrão transversal:** o prompt **declara o formato de saída** e há **um parser dedicado por
métrica**. Nenhum deles confia em JSON estruturado do modelo.

**Custo:** uma chamada de LLM por (métrica × exemplo). É o custo que afastou o eval do CI
nas duas referências (Q4).

**Aplicável:** sim. Três prompts + três parsers, sobre o provider seam que já temos.

### Q8 — Como o `hipporag` separa `retrieval_eval` de `qa_eval`

| | `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/retrieval_eval.py` | `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/qa_eval.py` |
|---|---|---|
| Classe | `RetrievalRecall` (linha 16) | `QAExactMatch` (linha 13), `QAF1Score` (linha 49) |
| Consome | `(gold_docs, retrieved_docs, k_list=[1,5,10,20])` (linha 24) | `(gold_answers, predicted_answers, aggregation_fn=np.max)` (linha 19) |
| Produz | `(pooled_eval_results, example_eval_results)` (linha 74) | `(pooled_eval_results, example_eval_results)` (linha 47) |

**O que a separação torna possível:** medir **recuperação** sem gerar resposta alguma. O
`retrieval_eval` só precisa de IDs; o `qa_eval` precisa da resposta gerada. São os dois tiers
do blueprint anterior, materializados como dois módulos com entradas disjuntas.

**O padrão que vale copiar — `(pooled, per_example)`.** Ambos devolvem o agregado **e** o score
por exemplo. Um baseline que guarda só a média responde "regrediu?"; um que guarda por exemplo
responde **"qual consulta regrediu?"**. Para uma guarda de regressão isso é a diferença entre um
alarme e um diagnóstico.

**Custo:** o dobro de dados no baseline. Para centenas de consultas, irrelevante.

**Aplicável:** **sim, e é uma correção ao que temos.** Nosso `compareToBaseline` opera sobre
agregados; guardar por exemplo é barato e transforma o baseline em ferramenta de diagnóstico.

## Cross-cutting Comparison

| Dimensão | `llama-index` | `hipporag` | `lightrag` | Nós hoje |
|---|---|---|---|---|
| Gold ID vem de | arquivo de corpus (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:72`) | arquivo (`supporting_facts`) | corpus temporário no teste | **template `<...>`** |
| Corpus ingerido pelo harness | sim (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:71-77`) | sim | sim (`tempfile`) | **não — exige banco pré-populado** |
| Escala dupla (sample + full) | não | **sim**, 2,4 KB vs 42 MB — `.claude/knowledge-base/references/hipporag/reproduce/dataset/sample_corpus.json` ao lado de `.claude/knowledge-base/references/hipporag/reproduce/dataset/hotpotqa_corpus.json` | n/a | não |
| Tier determinístico isolado | sim (`test_metrics.py`) | sim (`.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/retrieval_eval.py`) | sim | sim |
| Tier de juiz | 5 avaliadores, zero dependência externa — `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py:8` | não tem | não tem | **não tem** |
| Score por exemplo no resultado | não | **sim**, `(pooled, per_example)` — `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/qa_eval.py:47` | sim — `.claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py:47` | não |
| Caso negativo testado | não observado | não observado | **sim**, contador `no_hit_queries` — `.claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py:83-85` | não |
| Eval roda em CI | **não**, 0 de 14 — `.claude/knowledge-base/references/llama-index/llama-index-core/../.github/workflows/` | não observado | **não**, 0 de 8 — `.claude/knowledge-base/references/lightrag/tests/evaluation/../../.github/workflows/` | não |

Nenhuma referência é forte em tudo. O `llama-index` tem o desenho do carregamento e os juízes;
o `hipporag` tem a escala dupla e o score por exemplo; o `lightrag` tem o teste offline com caso
negativo. A recomendação abaixo compõe as três.

## ADRs

### D1 — Adotar o contrato `(corpus, queries, qrels)` com ingestão pelo harness

**Decisão:** o golden set passa a ser três estruturas carregadas juntas, e o harness ingere o
corpus antes de medir, como `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:66-77`. O gold ID nasce no arquivo de corpus.

**Rationale:** é a única forma observada que torna o resultado reproduzível numa máquina limpa.
Todas as três referências fazem isso; a nossa é a única que exige banco pré-populado — e é
justamente a que não consegue rodar em CI (#183).

**Alternativas rejeitadas:** manter gold IDs de documento e documentar o passo manual de
preenchimento (é o estado atual, e ele produziu uma prova não reprodutível); gerar o corpus
sinteticamente a cada execução (não seria estável entre execuções, e um baseline sobre corpus
instável não detecta regressão).

### D2 — Escala dupla: par `sample` versionado, dataset completo sob demanda

**Decisão:** versionar um par pequeno (alguns KB) no repositório e buscar o dataset completo
sob demanda, no **mesmo** formato e pelo **mesmo** carregador — o padrão `sample_corpus.json` /
`hotpotqa_corpus.json` do hipporag.

**Rationale:** resolve a tensão que afastou o eval do CI nas referências (Q4). O par pequeno dá
gate em todo PR a custo desprezível; o completo dá sinal real quando pedido. Um só caminho de
código, então o smoke exercita o que a execução real exercita.

**Alternativas rejeitadas:** versionar 42 MB (custo de clone para todo mundo, por um benefício
que só o eval usa); só o dataset grande sob demanda (nada roda em PR, e voltamos ao estado
atual); um "modo de teste" separado (é onde harness e produção divergem em silêncio).

### D3 — Baseline guarda `(agregado, por-exemplo)`, não só o agregado

**Decisão:** seguir `hipporag` e persistir os dois níveis no baseline.

**Rationale:** a média responde "regrediu?", o por-exemplo responde "qual consulta regrediu?".
Nosso `compareToBaseline` hoje só compara agregados, e um alarme sem diagnóstico é o tipo de
gate que o time aprende a ignorar.

**Alternativas rejeitadas:** só agregado (é o que temos; barato mas cego); guardar o resultado
bruto inteiro (cresce sem limite e vira ruído no diff do git).

### D4 — Gatear PR apenas no tier determinístico — e assumir que isso é decisão nossa

**Decisão:** o tier determinístico roda em todo PR; o tier de juiz roda agendado, com chave,
fora do caminho crítico.

**Rationale honesto:** **nenhuma das duas referências roda eval em CI** (0 de 14 e 0 de 8,
enquanto rodam teste em 14 e 8). Não podemos apresentar isto como prática emprestada. O que a
medição sustenta é a *separação*: o tier determinístico não tem chave nem não-determinismo — os
dois motivos plausíveis da exclusão delas — então gateá-lo é barato e defensável. O tier de
juiz herda exatamente esses problemas e fica fora.

**Alternativas rejeitadas:** gatear PR nos dois tiers (importa o não-determinismo do LLM para o
caminho crítico, e a primeira falha espúria faz alguém desligar o gate); não gatear nada
(mantém o estado atual, onde o eval existe e nada o executa).

### D5 — Cobrir o caso negativo desde o primeiro dataset

**Decisão:** o golden set inclui, desde o início, ao menos uma consulta **sem** documento
relevante, e o relatório traz um contador de consultas sem acerto — como
`no_hit_queries` do lightrag.

**Rationale:** `.claude/rules/testing.md § 4.1` exige caso negativo, e um harness que só mede
caminho feliz não distingue "recuperou o certo" de "recuperou qualquer coisa". Foi a única
referência que testou isso, e é barato.

**Alternativas rejeitadas:** adicionar depois (a estrutura do dataset e do relatório muda para
acomodar o contador — fazer depois é retrabalho garantido).

## Recommendations for the project

Priorizadas, uma proposta concreta por decisão, para o `/to-plan` do M10:

1. **Carregador `(corpus, queries, qrels)` + ingestão pelo harness** (D1, Q6). O gold ID sai do
   arquivo de corpus e é carregado até o resultado. Elimina a dependência de banco pré-populado
   que produziu a #183.
2. **Par `sample` versionado + dataset completo sob demanda** (D2, Q5), mesmo formato e mesmo
   carregador.
3. **Três prompts de juiz com parser dedicado por métrica** (D4 anterior + Q7): faithfulness
   binário com detecção por substring; correctness 1-5 com corte ≥ 4; answer-relevancy no
   formato `[RESULT] <int>`. Sobre o provider seam existente — zero dependência nova,
   confirmado por Q3.
4. **Baseline com `(agregado, por-exemplo)`** (D3, Q8), para que a regressão aponte a consulta.
5. **Teste offline de recuperação com corpus temporário, incluindo caso negativo** (D5, Q2) —
   é a lacuna do nosso tier offline hoje.
6. **`eval.yml`: determinístico em todo PR, juiz agendado** (D4, Q4), com a justificativa
   registrada de que a separação é decisão nossa e não prática emprestada.

## Blocked questions (if any)

Nenhuma. As 8 perguntas foram respondidas com citação verificável.

## Halt-loop progress (audit trail)

| Q | Corner | Estado | Evidência principal |
|---|---|---|---|
| Q1 | tests | done | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py:24,54,81,107` |
| Q2 | tests | done | `.claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py:47,49,83-85` |
| Q3 | deps | done | imports dos 5 avaliadores + `ragas`=0 em `r2r/py/pyproject.toml` |
| Q4 | tools | done | 0/14 e 0/8 workflows |
| Q5 | tools | done | `reproduce/dataset` — 8 arquivos, 42 MB, par `sample` |
| Q6 | techniques | done | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:52,66,71-77,84-95` |
| Q7 | techniques | done | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py:16,187,199` · `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/correctness.py:29-41` · `answer_relevancy.py:22,31` |
| Q8 | techniques | done | `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/retrieval_eval.py:16,24,74` · `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/qa_eval.py:13,19,47,49` |

Execução inline do contrato por-iteração (não via ralph-loop aninhado): havia um Stop hook de
sessão ativo, e dois loops de Stop hook sobre estado sobreposto é o anti-padrão nomeado em
`.claude/rules/loop-engine-convention.md`.

## Related

- Prior art que este blueprint NÃO reabre: `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md`
- Plano: `.claude/knowledge-base/discoveries/plans/v9-m10-eval-harness-measurable-plan.md`
- Edge cases absorvidos: `.claude/knowledge-base/reviews/v9-m10-eval-harness-measurable-edge-cases-2026-07-29.md`
- Issue que motivou: #183
- Regras consumidas: `.claude/rules/architecture.md § 2` (DIP), `.claude/rules/testing.md § 4.1` (caso negativo)
