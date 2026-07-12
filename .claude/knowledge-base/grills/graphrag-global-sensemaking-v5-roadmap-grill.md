---
slug: graphrag-global-sensemaking-v5
date: 2026-07-12
generated_by: roadmap-init (v5 successor authoring)
questions_answered: 7
unresolved_dims: []
status: completed
---

# Roadmap grill: graphrag-global-sensemaking-v5

Successor to ROADMAP-v4 (connectors). Spine chosen by user: **GraphRAG global-sensemaking**.
Grounded in: `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (SHIPPABLE 98.2),
the shipped M19/M20 (bounded graph retriever + pgvector entity/edge store), and the
competitive analyses under `.claude/knowledge-base/competitive/`.

### Q1/7: Root problem + for whom

**Question:** Qual é o problema-raiz que o v5 resolve, e para quem dói hoje?

**Recommended:** GraphRAG shipado (M19/M20) é local/bounded (ancoragem por similaridade + 1-2 hop CTE) — responde lookup relacional/multi-hop local, mas NÃO responde sensemaking global (temas do corpus inteiro, tensões atravessando toda a base, panorama executivo). Vector-RAG devolve top-k fragmentos que não sintetizam nível-corpus. Falta a camada de community-summarization (Leiden → community reports hierárquicos → map-reduce sobre sumários) do MS GraphRAG. Dói para times de "chat com toda a base" cujas perguntas de maior valor são agregativas/estratégicas (analistas, research/BI, suporte com "o que está tendendo?").

**User answer:** Aceito (confirmou o problema-raiz e o público como recomendados).

### Q2/7: Primary users

**Question:** Quem são os usuários primários (papel; interno/externo; um time ou vários)?

**Recommended:** Dois níveis. (1) Direto/foco: o engenheiro-integrador que constrói um Agent/produto sobre @usetheo/rag e precisa do global-sensemaking como mais um strategy/modo selecionável (como strategy:'graph' hoje), via API/SDK/MCP, sem orquestrar community-detection. (2) Indireto/beneficiário: o analista/research/BI/suporte do integrador que faz as perguntas agregativas — nunca toca a API, mas define o eval-set (strata global-sensemaking do harness M19 = régua). Mantém a natureza de primitivo: entregamos a capacidade global-query como modo do primitivo; o Agent decide quando usar. Community reports + global map-reduce = feature de indexação+query do primitivo, NÃO orquestração agêntica (fronteira do blueprint preservada).

**User answer:** Aceito a recomendação (foco no integrador; analista como beneficiário/régua-de-eval).

### Q3/7: In scope (v5)

**Question:** O mínimo para o v5 estar "vivo" (global-sensemaking entregue)?

**Recommended (espinha ~4 milestones, evidence-gated, estágio 1 já existe = grafo M19):**
1. Community detection sobre graph_entities/graph_edges — Leiden/Louvain hierárquico, workspace-scoped, tabela pgvector graph_communities (sem Neo4j/AGE). Sem LLM.
2. Community report generation — LLM por comunidade, hierárquico, flag, idempotente (merge-by-community ~ M11 sha-dedup), com métrica de custo.
3. Global-query strategy:'global' — map-reduce sobre reports, atrás do mesmo port Retriever/answer (reusa M22/M23), selecionável em /v1/answers. GATED no eval win vs hybrid+rerank E graph-bounded; senão NO-GO documentado.
4. Eval + observabilidade — estende harness M19 (strata global já existe) com ganho/custo/latência + métricas runtime (community count, report tokens, fan-out) = wiring pillar (c).

**User answer:** Aceito a recomendação (detection → reports → global-query → eval-gate; DRIFT/incremental fica gated/stretch, não must-have).

### Q4/7: Out of scope (v5)

**Question:** O que fica explicitamente fora do v5?

**Recommended (5 cortes):**
1. Orquestração multi-hop agêntica — fica com o Agent consumidor (fronteira do blueprint; reforça primitivo-não-orquestrador).
2. Graph-DB dedicado (Neo4j/AGE/cypher) — comunidades+reports em pgvector puro (Rule 9; Model-B).
3. Manutenção incremental/DRIFT das comunidades como must-have — gated/stretch; base recomputa em batch/re-index, não online.
4. UI de exploração de comunidades — problema do dashboard/consumidor (headless).
5. Novos providers/connectors e retrieval-SOTA (ColBERT etc.) — os outros dois temas citados viram candidatos a v6; v5 tem espinha única.
Nuance de custo: sem LLM-por-chunk (driver de ~75% permanece evitado); único novo custo LLM = per-community report, atrás de flag+métrica+gate.

**User answer:** Aceito a recomendação (os cinco cortes; DRIFT fica gated; retrieval-SOTA fica para v6).

### Q5/7: Hard constraints (v5)

**Question:** Restrições invioláveis que limitam o espaço de solução?

**Recommended (6 constraints):**
1. pgvector puro, workspace-scoped (graph_communities + reports carregam workspace_id; Model-B; sem Neo4j/AGE; migrations idempotentes ~ M19).
2. DIP no port Retriever existente — strategy:'global' sem reescrever pipeline (blueprint D4); compõe com rerank/filter/recency.
3. Custo LLM medido e limitado — reports = único novo custo LLM; flag opt-in + contador tokens/custo + teto configurável; NÃO reintroduzir LLM-por-chunk.
4. LLMProvider injetável, determinismo no teste (fake; OpenAI real só no dogfood live); idempotência (seed fixo Leiden → reports re-usáveis por sha).
5. Gate de evidência inviolável (Rules 10/11) — nada caro sem eval da strata global provar ganho vs baseline; harness M19 = régua.
6. TS monorepo, sem dep pesada sem deps-audit; Leiden/Louvain via lib leve madura (rung 4) ou impl mínima; sem serviço Python/GPU externo (só se eval exigir → milestone gated).
Escala: detection roda em ≥1M chunks (grafo de entidades << chunks; teto de entidades/edges por workspace medido, não assumido).

**User answer:** Aceito a recomendação.

### Q6/7: Measurable ship criterion (v5)

**Question:** Número/comportamento que declara o v5 shipped?

**Recommended (evidence-first, como v3):** Ship = strategy:'global' vence o melhor baseline na strata global-sensemaking do harness M19 com custo sob teto — OU NO-GO documentado. Todas valem:
1. Ganho: win-rate >= 60% de strategy:'global' vs melhor{hybrid+rerank, graph-bounded} na strata global (métrica comprehensiveness+diversity LLM-as-judge que o harness M19 define).
2. Sem regressão local: stratas local-fact/multi-hop não pioram (modo aditivo/selecionável).
3. Custo/latência sob teto: custo de indexação (reports) por 1k chunks abaixo do teto reportado por métrica; global-query p95 dentro de orçamento declarado.
4. Selecionável e2e: strategy:'global' via /v1/answers(+stream), exercido por contrato + dogfood live (API+SDK+MCP).
5. NO-GO honesto: se (1) falhar com pipeline pronto, fecha com audit de evidência + código atrás de flag off (não removido) — ainda é v5 entregue.
Win-rate relativo (não accuracy absoluta) porque resposta agregativa não tem ground-truth exata; metodologia do MS GraphRAG + suportada pelo harness M19.

**User answer:** Aceito a recomendação.

### Q7/7: North-star metric (v5)

**Question:** Métrica-guia de longo prazo (movendo-se, prova que a aposta está ganhando)?

**Recommended:** Global-Query Success Rate (GQSR) subindo release-a-release — fração de perguntas globais/agregativas (classificador de strata) que strategy:'global' responde com resposta ACEITA (dogfood: operador marca útil; prod: ausência de re-pergunta/fallback + thumbs-up). Piso-alvo >= 70% em 2 releases pós-ship. Vector-RAG não move essa métrica → validade construtiva; é de consumidor, não vaidade; fecha loop com o dogfood total program; guia milestones gated (GQSR estagna → dispara DRIFT/incremental). Satélite guarda-corpo: custo-LLM-indexação/1k-chunks estável ou caindo enquanto GQSR sobe.

**User answer:** Aceito a recomendação (GQSR como north-star; custo-indexação/1k como satélite).

---

## Grill complete — all 7 dimensions resolved. Authoring ROADMAP-v5.md.
