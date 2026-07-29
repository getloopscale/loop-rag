---
slug: v9-m10-eval-harness-measurable
milestone_id: M10
roadmap: ROADMAP-v9.md
owner: paulo
created_at: 2026-07-29
cycle: discover
phase: plan
version: 1.1
edge_cases_absorbed: .claude/knowledge-base/reviews/v9-m10-eval-harness-measurable-edge-cases-2026-07-29.md
---

# Discovery Plan: o que torna um harness de eval reprodutível e executável em CI

## Context

O M10 existe porque o harness de eval do theo-rag **não mede**. Estado levantado em
2026-07-29, antes deste plano:

| Dimensão | Medição |
|---|---|
| Métricas determinísticas | `recallAtK`, `precisionAtK`, `mrr`, `ndcgAtK`, `hitRateAtK` — implementadas, 22 testes sem mock |
| `fixtures/labeled-corpus.json` | 2 casos, **2/2 gold IDs em template `<...>`** |
| `fixtures/pdf-corpus/labeled-corpus.json` | 2 casos, **2/2 em template** |
| LLM-as-judge | inexistente — `meanFaithfulness` consome booleanos que ninguém produz |
| `baselines/eval-baseline.json` | **não existe** |
| `eval.yml` | inativo (`.reference`) |

Consequência registrada como issue **#183**: o M0 do `ROADMAP-v3.md` está `[x]` afirmando
*"proven against real pgvector"*, e essa prova não é reprodutível, não está registrada e não
roda em CI — e o M1 daquele roadmap declara herdar dela.

## O que JÁ está documentado (não re-documentar)

`.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md` (2026-07-10,
`/discover-confidence` = SHIPPABLE 97.6) já respondeu, com citações verificadas:

- A estrutura de **dois tiers** (determinístico vs juiz LLM) e que ambas as referências convergem nela.
- **Build-vs-buy**: não adotar RAGAS/DeepEval como dependência de *runtime* (ADR D2), com a
  evidência de que o próprio `r2r` mantém RAGAS cookbook-only.
- O formato de golden set `QueryResponseDataset` e a decisão de curar à mão antes de gerar
  sinteticamente (YAGNI).

Das 5 recomendações daquele blueprint, **só a 1 foi implementada**. Este plano NÃO reabre
nenhuma dessas decisões.

## Objective

Responder o que o blueprint anterior deixou aberto: **como uma implementação de referência faz
um eval ser reprodutível por um terceiro e executável em CI**, para que o M10 seja construído
sobre prática verificada em vez de invenção.

**Critério de sucesso mensurável do blueprint resultante:** para cada uma das 4 perguntas de
desenho abaixo, o blueprint traz (a) o mecanismo concreto com `file:line`, (b) o custo que ele
impõe, e (c) uma recomendação aplicável ao nosso stack TS/pgvector — ou uma recusa
justificada.

As 4 perguntas de desenho que o M10 precisa ver respondidas:

1. Como o corpus vira parte do artefato de teste em vez de pré-condição de ambiente?
2. Qual a forma exata dos prompts de juiz e como são testados sem chave?
3. Como o baseline é persistido e a regressão detectada?
4. Como os dois tiers são separados em CI (sem chave em todo PR; com chave agendado)?

## In-Scope / Out-of-Scope

| Projeto | In scope | Out of scope |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/evaluation/**`, `llama-index-core/tests/evaluation/**`, `.github/workflows/**` | `llama-index-integrations/**` (centenas de integrações de vendor, irrelevantes ao desenho do harness), `docs/**`, `llama-index-packs/**` |
| `.claude/knowledge-base/references/hipporag/` | `reproduce/**`, `src/hipporag/evaluation/**` | `src/hipporag/` fora de `evaluation/` (o motor de grafo é o produto deles, não o harness), `examples/**` |
| `.claude/knowledge-base/references/lightrag/` | `tests/evaluation/**`, `reproduce/**`, `.github/workflows/**` | `lightrag/kg/**` e demais módulos de produto, `docs/**`, `webui/**` |
| `.claude/knowledge-base/references/r2r/` | `py/pyproject.toml` **apenas** | todo o resto — o blueprint anterior já extraiu o que r2r tinha a dizer sobre eval (ADR D2); reabrir seria re-documentar |

## ADRs — decisões sobre COMO investigar

### D1 — Três referências, não uma; e nenhuma delas é RAGAS

**Decisão:** investigar `llama-index` (harness maduro e genérico), `hipporag` e `lightrag`
(dois sistemas RAG com diretório `reproduce/` próprio). Não clonar RAGAS nem DeepEval.

**Rationale:** a pergunta aberta é **reprodutibilidade**, e um diretório `reproduce/` é
evidência direta de um projeto que se propôs a isso. `llama-index` dá o desenho genérico;
os dois RAGs dão a prática aplicada. Clonar RAGAS agora acrescentaria superfície de licença
e tempo para responder uma pergunta (juiz) que o blueprint anterior já respondeu.

**Alternativas rejeitadas:** só `llama-index` (desenho sem prática aplicada — não mostraria
como um projeto RAG real embala seu corpus); clonar RAGAS (custo de licença e tempo por
resposta já obtida); usar `r2r` como terceira fonte (não tem diretório de eval — verificado).

### D2 — Orçamento por projeto, com condição de parada por pergunta

`llama-index`: 3h · `hipporag`: 1h30 · `lightrag`: 1h30 · `r2r`: 15min.

**Condição de parada por pergunta:** duas leituras de arquivo sem novo fato que mude a
recomendação → marcar a pergunta `blocked` com o motivo e seguir. Sem isto, o halt-loop do
`/discover-execute` gasta o orçamento numa pergunta só.

### D3 — Corner "Dependencies" recebe 1 pergunta, não 3

**Decisão:** alocar apenas Q3 ao corner de dependências.

**Rationale:** a decisão de dependência **já está tomada e documentada** (ADR D2 do blueprint
anterior: nada de RAGAS/DeepEval em runtime). Este plano só precisa **confirmar que a decisão
segue válida** contra o que as referências de fato declaram, não re-deliberá-la. Gastar 3
perguntas aqui roubaria orçamento das perguntas de desenho que estão realmente abertas.

### D4 — Risco aceito: nenhuma referência é TypeScript (EC-6)

**Decisão:** prosseguir com três referências Python (`llama-index`, `hipporag`, `lightrag`),
sabendo que todo mecanismo observado precisará ser traduzido para TS + pgvector.

**Rationale:** a pergunta em aberto é de **desenho** — o que embalar, como separar tiers, onde
nasce o gold ID — e desenho atravessa linguagem. O risco concreto é que a tradução não seja
fiel: `GenericDataLoader` do BEIR não tem equivalente e teremos de escrever o carregador.

**Mitigação e limite honesto:** os halt-loop checkpoints já exigem que cada resposta declare se
é aplicável ao nosso stack. Este ADR nomeia o resíduo: **estimar mal o custo da tradução** é
risco do `/to-plan`, não do blueprint, e nenhuma leitura de código Python o elimina.

**Alternativa rejeitada:** procurar uma referência TS de eval de RAG — não existe uma madura na
zona, e cloná-la agora custaria licença e tempo para responder uma pergunta de desenho que as
três atuais já respondem.

## Research Questions

| # | Question | Corner | Fase A (broad — map) | Fase B (deep — Read at hotspot) | Expected answer shape |
|---|---|---|---|---|---|
| Q1 | Como o `llama-index` testa as métricas de recuperação **sem LLM e sem chave**? Que fixtures usa e o que exatamente asserta? | tests | `Grep -n "def test_\|mock\|patch" .claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py` para localizar os casos e detectar mock | `Read` os 2–3 casos apontados pela Fase A | ≤ 15 linhas: (a) há mock? (b) forma da asserção (c) o que é fixture vs esperado — teto do checkpoint EC-5 |
| Q2 | O que o `test_evaluation_offline_retrieval_check.py` do lightrag verifica offline, e qual fronteira ele cobre que um teste unitário de métrica não cobre? | tests | `Grep -n "def test_\|assert" .claude/knowledge-base/references/lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py` (101 linhas) | `Read` o arquivo inteiro | Lista do que é exercitado + a fronteira coberta, contrastada com Q1 |
| Q3 | O tier de juiz do `llama-index` puxa dependência além do core, e o `r2r` declara `ragas` no manifesto? (confirmação da ADR D2 anterior, não re-deliberação) | deps | `Grep -n "^import\|^from" nos 5 arquivos de juiz` + `Grep -c "ragas" .claude/knowledge-base/references/r2r/py/pyproject.toml` | `Read` apenas os blocos de import que a Fase A mostrar não-triviais | Lista de imports + contagem de `ragas` (esperado 0) + veredito: ADR D2 segue válida ou não |
| Q4 | Algum workflow de CI do `llama-index` ou do `lightrag` executa eval? **(EC-1: medido = 0 em ambos; o negativo É a resposta.)** | tools | `Grep -rl "eval"` e **também** `Grep -rl "pytest\|test"` em `.claude/knowledge-base/references/llama-index/.github/workflows/` e `.claude/knowledge-base/references/lightrag/.github/workflows/` — a segunda contagem distingue "não roda eval" de "não roda teste" | `Read` o workflow de teste mais próximo, se houver, para ver o que É gateado | Tabela workflow → gatilho → gated? → bloqueia PR? **OU** a constatação de que nenhuma referência gateia PR em eval, com as duas contagens |
| Q5 | O que o `reproduce/` do `hipporag` **embala** para tornar um resultado reproduzível? **(EC-3: `README.md` tem 0 linhas — a evidência está no diretório.)** | tools | `ls -la` + `du -sh` em `.claude/knowledge-base/references/hipporag/reproduce/dataset` (8 arquivos, 42 MB medidos) | `head -c 2000` de um `*_corpus.json` e de um `*.json` de queries, para extrair o shape | Inventário do versionado + shape do corpus + **custo em disco** — 42 MB é o trade-off que o M10 decidirá |
| Q6 | Como o `BeirEvaluator` obtém e **ingere o próprio corpus**, e qual a estrutura exata de `(corpus, queries, qrels)`? | techniques | `Grep -n "corpus\|qrels\|queries\|download\|def " .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py` | `Read` o arquivo (109 linhas) | Fluxo passo a passo + shape das 3 estruturas + **onde o gold ID nasce** |
| Q7 | Qual a forma exata do prompt e do **parsing da saída** dos avaliadores de juiz? **(EC-2: coexistem `relevancy.py`, `answer_relevancy.py` e `context_relevancy.py`.)** | techniques | `Grep -n "PROMPT\|template\|score\|threshold\|parse" nos 5 arquivos` sob `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/` | `Read` os blocos de prompt e de parsing que a Fase A apontar | Por métrica: template, escala, corte, parsing. **E** qual dos três de relevância mede o quê, nomeando o que corresponde ao `answer relevancy` do DoD |
| Q8 | Como o `hipporag` separa `retrieval_eval.py` de `qa_eval.py` — o que cada um consome e produz? | techniques | `Grep -n "def \|class \|return" nos dois arquivos` (73 e 95 linhas) | `Read` as assinaturas e os retornos | Entrada/saída de cada um + o que a separação torna possível. **Checkpoint EC-4:** precisa citar `file:line` de `hipporag/`, não só de `beir.py` |

**Orçamento:** 8 perguntas. Por corner: tests=2, deps=1, tools=2, techniques=3. Respeita
5–10 total, ≤ 3 por corner, ≥ 1 por corner.

## Coverage Matrix

| Pergunta | Corner | Método declarado | Caminho pré-validado |
|---|---|---|---|
| Q1 | Read | tests | `llama-index/llama-index-core/tests/evaluation/test_metrics.py` ✓ |
| Q2 | Read | tests | `lightrag/tests/evaluation/test_evaluation_offline_retrieval_check.py` ✓ |
| Q3 | Grep | deps | `llama-index/.../evaluation/{faithfulness,answer_relevancy,correctness}.py` ✓ · `r2r/py/pyproject.toml` ✓ |
| Q4 | ls + Grep | tools | `llama-index/.github/workflows/` ✓ · `lightrag/.github/workflows/` ✓ |
| Q5 | ls + du + head (README vazio — EC-3) | tools | `.claude/knowledge-base/references/hipporag/reproduce/dataset` ✓ (8 arquivos, 42 MB) |
| Q6 | Read | techniques | `llama-index/.../evaluation/benchmarks/beir.py` ✓ |
| Q7 | Read (5 arquivos — EC-2) | techniques | `faithfulness.py` ✓ `correctness.py` ✓ `relevancy.py` ✓ `answer_relevancy.py` ✓ `context_relevancy.py` ✓ |
| Q8 | Read | techniques | `hipporag/src/hipporag/evaluation/{retrieval_eval,qa_eval}.py` ✓ |

**Cobertura: 8/8 = 100%.** Nenhuma pergunta diferida. Todos os caminhos verificados por
`test -e` em 2026-07-29 antes deste plano ser escrito.

## Regras do projeto que qualquer padrão emprestado deve respeitar

- **`.claude/rules/testing.md § 2`** — a pirâmide. O tier determinístico é **unitário** (sem
  I/O, milissegundos); o tier de juiz é **integração** (fronteira externa real). Um padrão
  emprestado que colocasse chamada de LLM no tier unitário seria rejeitado por violar isto.
- **`.claude/rules/testing.md § 4.1`** — casos de borda **e** negativos. Um harness que só
  mede o caminho feliz (todas as perguntas com gold presente) é meia suíte: precisa também de
  consulta sem resultado relevante e de qrel vazio.
- **`.claude/rules/architecture.md § 2`** — DIP. O evaluator é domínio puro; pool, embedder,
  recuperador e provider de juiz entram **injetados**. Qualquer padrão que acople o evaluator
  a um cliente concreto é rejeitado.
- **`.claude/rules/parsimony-ladder.md`** — degraus 2 a 4. Antes de escrever qualquer peça
  nova, verificar se a stdlib, uma primitiva da plataforma ou uma dependência já declarada
  resolve. O harness já existe: o M10 estende, não reescreve.

## Halt-loop Checkpoints

Uma sub-tarefa só pode ser marcada `done` quando:

1. A resposta cita **pelo menos um `file:line`** que resolve na zona de referências.
2. A resposta declara o **custo** do mecanismo (dependência nova? chave? tempo de CI?) — sem
   isso a recomendação não é acionável.
3. A resposta diz explicitamente se o mecanismo é **aplicável ao nosso stack** (TS + pgvector)
   ou não, com a razão. "Interessante" não é conclusão.

4. **(EC-4)** Q8 só é `done` se a resposta citar ao menos um `file:line` de `hipporag/` — não
   apenas de `beir.py`. Q6 e Q8 tratam ambas de separação de tiers, e é fácil responder a
   segunda repetindo a primeira; o checkpoint força a segunda referência a contribuir de fato.
5. **(EC-5)** Q1 só é `done` se a resposta couber em **≤ 15 linhas** e responder três coisas:
   (a) há mock? (b) qual a forma da asserção? (c) o que é fixture e o que é esperado.
   `test_metrics.py` tem 247 linhas; sem esse teto o risco não é ficar sem resposta — é o
   blueprint virar transcrição parafraseada de teste alheio, o que além de inútil roça a
   fronteira de `reference-provenance.md § 3` (ler e escrever a nossa versão, não transcrever).

Uma sub-tarefa é marcada `blocked` — e não `done` — quando a condição de parada de D2 dispara.
Um `blocked` honesto é aceitável; um `done` sobre resposta parcial não é.

## Acceptance Criteria

- [ ] As 8 perguntas estão `done` ou `blocked` com motivo declarado.
- [ ] Todo caminho citado no blueprint resolve em `.claude/knowledge-base/references/` (hard cap de
      citação fabricada do `discover-blueprint-golden-rule.md § 1`).
- [ ] Os 4 coverage corners do blueprint estão populados com conteúdo não-placeholder.
- [ ] O blueprint tem ≥ 1 ADR próprio sobre o que adotar e o que recusar.
- [ ] Nenhuma das decisões já tomadas no `eval-harness-blueprint.md` é reaberta sem ADR que a
      nomeie explicitamente.

## Global Definition of Done

`/discover-confidence` ≥ `SHIPPABLE_WITH_CAVEATS` contra
`.claude/rules/discover-blueprint-golden-rule.md`. Verdict `INVALID` retorna a este plano para
reescrita — `/discover-improve` não conserta hard cap.
