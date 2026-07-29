# Discover Edge Case Review — v9-m10-eval-harness-measurable

Date: 2026-07-29
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/v9-m10-eval-harness-measurable-plan.md`
Research questions analyzed: 8
Edge cases found: 6 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 1)

Todo achado abaixo foi **medido** contra os clones que existem hoje na zona, não inferido do
texto do plano.

## MUST FIX

### EC-1: Q4 pressupõe que existe um workflow de eval — e não existe em nenhuma das duas referências

- **Affected question:** Q4
- **Family:** Method / Interpretation
- **Scenario:** o método é `Grep -l "eval"` nos workflows de `llama-index` e `lightrag`. Medido
  hoje: **0 workflows em cada um** mencionam `eval`. O halt-loop vai encontrar conjunto vazio e
  a "forma esperada da resposta" declarada no plano — *"Tabela workflow → gatilho → gated? →
  bloqueia PR?"* — não tem linhas para preencher.
- **Impact:** a pergunta ou é marcada `blocked` por engano (quando na verdade **foi**
  respondida, com um negativo), ou o executor inventa uma tabela. As duas saídas são ruins: a
  primeira desperdiça um achado forte, a segunda é fabricação.
- **Suggested fix:** reescrever a forma esperada de Q4 para admitir o negativo —
  *"tabela preenchida OU a constatação explícita de que nenhuma referência roda eval em CI,
  com a contagem que a sustenta"* — e acrescentar ao método um segundo passo:
  `Grep -rl "pytest\|test" nos workflows`, para distinguir "não roda eval" de "não roda teste
  nenhum". O negativo é o achado mais importante de Q4: se nenhuma referência gateia PR em
  eval, a nossa decisão de fazê-lo é **nossa**, e precisa de justificativa própria em vez de
  aparecer como prática emprestada.

### EC-2: Q7 nomeia `answer_relevancy.py`, mas existem TRÊS arquivos de relevância

- **Affected question:** Q7
- **Family:** Reference path
- **Scenario:** medido: coexistem `relevancy.py`, `answer_relevancy.py` e
  `context_relevancy.py`. O `eval-harness-blueprint.md` anterior citou
  `relevancy.py (RelevancyEvaluator:42)` — arquivo **diferente** do que Q7 aponta.
- **Impact:** o blueprint novo descreveria um avaliador e o antigo outro, ambos chamados
  "relevancy", sem ninguém notar. Pior que uma citação errada: duas citações certas sobre
  coisas diferentes, que se contradizem em silêncio.
- **Suggested fix:** Q7 passa a ler os **três** e a declarar explicitamente qual mede o quê
  (resposta-vs-pergunta, contexto-vs-pergunta, resposta-vs-contexto), nomeando qual deles
  corresponde ao `answer relevancy` do DoD do M10. São 3 arquivos pequenos; o custo é marginal
  e elimina a ambiguidade na origem.

### EC-3: Q5 lê um `README.md` que está VAZIO (0 linhas)

- **Affected question:** Q5
- **Family:** Reference path / Method
- **Scenario:** `hipporag/reproduce/README.md` tem **0 linhas**. O método declarado
  (`Read` do README) devolve nada, e a pergunta — *"o que o `reproduce/` embala?"* — fica sem
  fonte.
- **Impact:** Q5 seria marcada `blocked` quando a evidência **existe**: `reproduce/dataset/`
  tem 8 arquivos e **42 MB**, incluindo `hotpotqa_corpus.json` e
  `2wikimultihopqa_corpus.json` — ou seja, o corpus versionado junto do código, que é
  exatamente o mecanismo que a pergunta quer entender.
- **Suggested fix:** trocar o método de Q5 para inspecionar `reproduce/dataset/` diretamente
  (`ls -la` + `head` do JSON para o shape + `du -sh` para o custo) e usar o README apenas se
  tiver conteúdo. Acrescentar ao resultado esperado o **custo em disco**, porque 42 MB
  versionados é precisamente o trade-off que o M10 vai ter de decidir.

## SHOULD TEST

### EC-4: Q6 e Q8 podem convergir para a mesma resposta e o executor não notar

- **Affected question:** Q6, Q8
- **Suggested halt-loop checkpoint:** antes de marcar Q8 `done`, verificar que a resposta dela
  cita pelo menos um `file:line` de `hipporag/` — não apenas de `beir.py`. As duas perguntas
  tratam de separação de tiers e é fácil responder Q8 repetindo Q6; o checkpoint força que a
  segunda referência realmente contribua.

### EC-5: `test_metrics.py` tem 247 linhas e Q1 pode virar transcrição

- **Affected question:** Q1
- **Suggested halt-loop checkpoint:** Q1 só é `done` quando a resposta couber em ≤ 15 linhas e
  responder três coisas: (a) há mock? (b) qual a forma da asserção? (c) o que é fixture e o que
  é esperado. Sem esse teto, o risco não é ficar sem resposta — é o blueprint virar cópia
  parafraseada de 247 linhas de teste alheio, o que além de inútil roça a fronteira de
  provenance (`reference-provenance.md § 3`: ler e escrever a nossa versão, não transcrever).

## DOCUMENT

### EC-6: Risco aceito — nenhuma referência é TypeScript

- **Accepted risk:** `llama-index`, `hipporag` e `lightrag` são todos Python. Todo mecanismo
  observado precisará ser traduzido para TS + pgvector, e a tradução pode não ser fiel — por
  exemplo, `GenericDataLoader` do BEIR não tem equivalente e teremos de escrever o carregador.
  Aceito conscientemente porque a pergunta em aberto é de **desenho** (o que embalar, como
  separar tiers, onde nasce o gold ID), e desenho atravessa linguagem. O plano já mitiga
  parcialmente ao exigir, nos halt-loop checkpoints, que cada resposta declare se é aplicável
  ao nosso stack — este ADR apenas nomeia que a tradução é trabalho do `/to-plan`, não do
  blueprint, e que estimá-la mal é o risco residual.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 | 0 |
| Q2 | 0 | 0 | 0 | 0 |
| Q3 | 0 | 0 | 0 | 0 |
| Q4 | 1 | 1 | 0 | 0 |
| Q5 | 1 | 1 | 0 | 0 |
| Q6 | 1 | 0 | 1 | 0 |
| Q7 | 1 | 1 | 0 | 0 |
| Q8 | 1 | 0 | 1 | 0 |
| (transversal) | 1 | 0 | 0 | 1 |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT

Os três MUST FIX são todos da mesma família — **o plano assumiu conteúdo sem verificar
conteúdo**, tendo verificado apenas existência de caminho. Os caminhos existem; dois deles não
contêm o que a pergunta pressupõe (README vazio, zero workflows de eval) e um é ambíguo entre
três arquivos homônimos. Nenhum exige mudar o escopo: as três correções cabem em uma linha de
método cada.
