---
slug: eval-sota-cross-validation
generated_by: roadmap-feature
target_roadmap: ROADMAP-v9.md
date: 2026-07-29
status: completed
---

# Grill — cross-validation do eval contra benchmark publicado e contra o eval SOTA

## Contexto medido antes do grill

Levantamento feito em 2026-07-29, antes de qualquer pergunta, para que o grill fosse
sobre decisões e não sobre suposições:

| Dimensão | Estado medido |
|---|---|
| Métricas de recuperação | `recall@k`, `precision@k`, `MRR`, `nDCG@k`, `hitRate@k` — **em paridade com SOTA**, 22 testes sem mock |
| Corpus rotulado | `fixtures/labeled-corpus.json`: 2 casos, **2/2 gold IDs em template `<...>`** |
| Corpus de PDF (base do M1 do v3) | `fixtures/pdf-corpus/labeled-corpus.json`: 2 casos, **2/2 em template** |
| LLM-as-judge | **inexistente** — `meanFaithfulness` consome booleanos que ninguém produz |
| Baseline de regressão | `baselines/eval-baseline.json` **não existe** |
| Eval em CI | não — `eval.yml` está inativo como `.reference` |

Prior art relevante: `eval-harness-blueprint.md` (2026-07-10, SHIPPABLE 97.6), que estudou
`llama-index` e `r2r`. Das suas 5 recomendações, **só a 1 foi implementada** (métricas
determinísticas). Achado registrado como issue #183.

Peça que o blueprint **não** cobriu e foi fechada hoje pela leitura de
`knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:66-71`:
o `BeirEvaluator` carrega `(corpus, queries, qrels)` juntos e **o próprio harness ingere o
corpus**, e é por isso que os gold IDs são estáveis por construção e o benchmark roda em
qualquer máquina, inclusive CI.

## Q1 — Decomposição: um milestone ou dois?

**Pergunta:** hoje não há corpus utilizável nem juiz. Rodar contra um benchmark publicado
exige um harness que já meça. Como decompor?

**Resposta:** **dois milestones (M10 → M11).**

- **M10** torna o harness mensurável: corpus auto-contido no padrão BEIR, nível de juiz LLM
  (~3 prompts sobre o provider seam que já temos), baseline commitado, rodando em CI.
- **M11** faz a cross-validation propriamente dita: benchmark público + nosso eval contra o
  eval SOTA.

**Razão registrada:** sem o M10 o M11 não tem o que comparar — mediria um harness sem dado
contra um harness com dado, e o resultado não significaria nada. Separar também deixa a
dependência explícita para o `cycle-roadmap` agendar, e dá a cada milestone um DoD estreito
o bastante para o `/release` conseguir virar o checkbox.

## Q2 — Dependências

**Resposta:** **só o M2**, que já está `[x]`. O M10 começa imediatamente.

**Razão registrada:** os três datasets em `eval/datasets/` são todos `graphrag-*`, de um recurso que
o M2 removeu — refazer o corpus depende dessa remoção ter acontecido. Fora isso, o eval é ortogonal à
remediação de system design dos M3–M9. E há um argumento de ordem: a restrição "otimização sem medida
prévia" do v9 exige baseline medido no DoD de M4–M7; sem harness, esses milestones não teriam como
fechar. Medir primeiro destrava os demais em vez de competir com eles.

**Alternativas rejeitadas:** esperar o M3 (mexe no provider seam que o juiz usará — mas o retrabalho
seria pequeno perto de adiar a medição que os M4–M7 precisam); esperar M3–M7 (contradiz o DoD deles).

## Q3 — Benchmark público e implementação de referência

**Resposta:** **BEIR/nfcorpus + evaluator do `llama-index`**, com RAGAS adiado e **não agendado**.

Decisão delegada ao assistente pelo owner ("me ajude a escolher o melhor para nosso caso"), com o
raciocínio registrado aqui para auditoria:

1. **O que temos hoje para validar é o nível determinístico** — é o único que existe, e é dele que
   todo baseline dos M4–M7 depende. Validar primeiro o que sustenta outros milestones vale mais que
   validar o que ainda não nasceu.
2. **A forma mais forte da validação nem precisa rodar o pipeline da referência:** comparar as funções
   de métrica sobre entradas idênticas é comparação de função pura — determinística, sem chave, sem
   discrepância TS-vs-Python poluindo o resultado. Divergência ali é inequivocamente defeito nosso.
3. **nfcorpus já vem no formato que o M10 adota**, então M10 e M11 compartilham um caminho de dado.
   E o `llama-index` já está clonado: nenhuma superfície nova de licença.
4. **RAGAS só se distingue no nível de juiz.** Validar um juiz antes de ele existir é especulação
   (parcimônia, degrau 1). Nota importante: RAGAS como baseline de comparação **offline** não conflita
   com a ADR D2 do blueprint, que rejeitou RAGAS como dependência de **runtime** — são decisões
   diferentes, e confundi-las bloquearia um trabalho legítimo no futuro.

**Alternativa rejeitada com razão específica:** HotpotQA, embora o `llama-index` tenha integração
pronta, é multi-hop — e o v9 declara "retrieval agêntico / multi-hop orquestrado" fora de escopo.
Mediríamos uma capacidade que decidimos não ter, e o resultado seria ruim por desenho, não por defeito.

## Q4 — Riscos novos

Registrados no corpo de cada milestone. Em resumo: no M10, custo de tokens do juiz em CI (mitigado
tirando-o do gate de PR) e viés de um golden set curado por quem escreve o código (mitigado usando
corpus público como espinha). No M11, a necessidade de Python ao lado do TS (mitigada restringindo a
comparação a funções puras sobre JSON fixo) e divergência por **convenção** em vez de defeito — empate
de rank, corte de k, qrel com grau > 1 — mitigada declarando as convenções antes de rodar, para que a
comparação teste a implementação e não a interpretação.

---

**status:** completed
