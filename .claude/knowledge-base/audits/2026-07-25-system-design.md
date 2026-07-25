# Auditoria de System Design — looprag

**Alvo:** `/home/paulo/Projetos/getloopscale/data/looprag/packages`
**Data:** 2026-07-25 · **Fases executadas:** 1 a 6 · **Quality gates:** 4/4 `passed` (keep)
**Nota ponderada:** **3,15 / 5** (média simples 3,10 — a ponderação não carrega a conclusão)

Todo número deste relatório vem de uma consulta ao banco `system-design.db`. Onde uma fase anterior
registrou um número errado, a correção está declarada em § 2.6.

---

## 1. Sumário executivo

looprag é um monorepo TypeScript de quatro pacotes (`core`, `api`, `sdk`, `mcp`) — **48 módulos,
38.039 LOC de produção, 981 arquivos inventariados** — que implementa um motor de RAG multi-tenant
sobre um substrato único: Postgres + pgvector + pg-boss. Sem broker, sem Redis, sem segundo datastore.
A maturidade de system design é **acima da média para um projeto pré-1.0**: a fronteira de pacotes é
mecanicamente íntegra (260/260 arestas cross-package passam por uma subpath declarada), não há ciclo de
runtime em lugar nenhum, o DIP na camada de persistência é exemplar, e o repositório mantém um registro
de decisões que às vezes **recusa** agir (ADR 0003) e que enuncia evidência desconfirmatória **antes** da
confirmatória (ADR 0006). Isso é raro e precisa ser dito antes de qualquer defeito.

Os três riscos principais, em ordem:

**1. O pacote MCP publicado está quebrado no `install` — e nenhum gate consegue ver isso.**
`packages/mcp/src/tools.ts:3` faz um *value import* de `looprag/contract/connector`
(`CONNECTOR_PROVIDERS`, usado em `tools.ts:198` como `z.enum(...)`), mas `looprag` é
**devDependency** do pacote mcp. O build é `tsc` puro, `files: ["dist"]`, e o vazamento **já está no
artefato**: `packages/mcp/dist/tools.js:1` emite o bare specifier não-resolvível. Qualquer consumidor
que instale `looprag-mcp` de um registry morre no import com `ERR_MODULE_NOT_FOUND`. Localmente é
invisível por causa do hoisting do pnpm — nenhum teste, typecheck ou job de CI enxerga. A causa-raiz é
menor ainda: `packages/core/src/contract/index.ts` re-exporta 8 das 9 fatias de contrato — falta
`connector` —, então o import "normal" não existe e o autor foi buscar a subpath profunda. É o defeito
mais acionável do relatório: severidade **high**, esforço de **uma linha** mais um gate de CI.

**2. Sem `LOOPKNOWLEDGE_PG_URI`, a API sobe em modo efêmero e o readiness mente.** `resolvePool` avisa em
stderr e retorna `undefined` (`packages/api/src/server.ts:57-64`), `createApp` troca oito repositórios
por `Map`s sem limite (`packages/api/src/server/store/documents-store.ts:226`), e
`/v1/healthz/ready` responde **200 `ready`** com `checks.db='skipped'`
(`packages/api/src/server/handlers/healthz.ts:63-68`). Um deploy que perde a variável passa no probe,
aceita escritas, responde 2xx e perde tudo no restart. **Este achado foi levantado de forma independente
por duas raias da auditoria** — pela análise de estado (fase 3, `EST-1`, high/consensus) e pela análise
de trade-offs (fase 5b, `TRD-11`, high/consensus, classificado ali como o item de maior risco do
codebase). Duas raias convergindo é evidência mais forte do que qualquer uma isolada. O padrão correto
já existe no próprio repositório: o caminho da fila falha rápido com 503 na mesma variável ausente.

**3. Nenhuma chamada externa tem circuit breaker, e o caminho de resposta não tem deadline.** Zero
ocorrências de `circuit.?breaker|opossum|cockatiel|gobreaker` em `packages/{api,core,sdk,mcp}/src`. A
única primitiva de resiliência é `executeWithBackoff` (retry + jitter), que ainda por cima aninha com o
`maxRetries: 2` do SDK da OpenAI — **até 9 tentativas upstream por chamada lógica**. `POST /v1/answers`
não propaga o `AbortSignal` do cliente nem impõe orçamento de tempo, enquanto a rota irmã
`/v1/answers/stream` já resolveu exatamente isso. Uma degradação parcial de provedor vira colapso de
latência em vez de shed de carga.

Em uma frase: **as fronteiras estruturais estão sólidas; as fronteiras operacionais e a disciplina de
deleção não.** O codebase sabe se organizar melhor do que sabe se defender e se enxugar.

---

## 2. Escopo e metodologia

### 2.1 O que foi analisado

| Métrica | Valor |
|---|---|
| Módulos registrados | 48 |
| Arquivos inventariados | 981 (971 elegíveis, 10 excluídos) |
| Arquivos TypeScript | 859 |
| LOC total inventariado | 149.218 (84.446 não-teste · 64.772 teste) |
| LOC de produção nos módulos | 38.039 em 352 arquivos |
| Grafo de imports construído | 859 arquivos · 3.580 arestas |
| Fluxos de dados mapeados | 18 |
| Achados classificados por severidade | 96 |
| Achados consolidados de sistema | 10 |
| Decisões de trade-off avaliadas | 22 (16 documentadas · 6 não) |

Distribuição por pacote (LOC de módulos): `api` 20.344 (14 módulos) · `core/domain+infra` 14.507 (21) ·
`core/contract` 1.252 (9) · `sdk` 1.191 (2) · `mcp` 745 (2).

### 2.2 Fases executadas

| Fase | Escopo | Saída |
|---|---|---|
| 1 | Baseline: inventário de arquivos, registro de módulos (`domain_tag` + `boundary_type`), manifests e topologia do workspace | 981 arquivos, 48 módulos |
| 2 | Fronteiras & DDD | 18 `boundary_findings` |
| 3 | Fluxo de dados & estado | 18 `data_flows` + 15 `state_findings` |
| 4 | Prontidão para escala | 23 `scaling_findings` |
| 5a | Segurança de deleção | 18 `deletion_findings` |
| 5b | Trade-offs & pragmatismo | 22 `tradeoff_decisions` + 10 `system_design_findings` |
| 6 | Este relatório | `final_report.md`, 3 figuras, 6 rascunhos de ADR |

### 2.3 Histórico dos quality gates

Todos os quatro gates retornaram `passed` / *keep*. Os avaliadores fizeram verificação linha-a-linha dos
achados de maior severidade contra o código-fonte, não apenas checagem de preenchimento de campos.

| Gate | Fase | Nota | Status | O que foi verificado / o que foi descontado |
|---|---|---|---|---|
| 1 | 2 (fronteiras) | **0,92** | passed | Verificou o HIGH (`BND-1`) cláusula por cláusula, incluindo o artefato emitido `dist/tools.js:1`. Desconto: contagem errada de subpaths (30 → 29) e ausência de tag `consensus` em qualquer achado. |
| 2 | 3 (fluxo/estado) | **0,91** | passed | Melhor honestidade de threshold de todas as fases: 7 `consensus` / 7 `heuristic` / 1 `default`, com Nygard citado nominalmente. Desconto: nenhum `data_flow` carrega um registro explícito de *veredito* de resiliência. |
| 3 | 4 (escala) | **0,84** | passed | Ambos os CRITICAL verificados contra a fonte. Descontos de higiene de métrica — ver § 2.6. |
| 4 | 5a+5b (deleção/trade-offs) | **0,89** | passed | Ambos os HIGH de deleção verificados; a fase resolveu corretamente a pista de exports da fase 1 em vez de repeti-la. Descontos: repetição do erro de 30 subpaths; citação de span imprecisa; predominância de `heuristic`. |

### 2.4 Ferramentas — incluindo as que falharam

| Ferramenta | Resultado | Observação |
|---|---|---|
| `madge --circular` | **usada** | `core` 0 ciclos (320 arquivos), `api` 0 (242), `sdk` 1, `mcp` 1 (o mesmo, via `.d.ts`). Não distingue import type-only. |
| `dependency-cruiser` (`depcruise@17.4.3`) | **INUTILIZÁVEL** | O binário global reporta *typescript transpiler NOT FOUND* (`depcruise --info`: ✗ `.ts` ✗ `.tsx` ✗ `.d.ts`) e **cruzou 0 módulos**. Sem devDependency local e sem rede para instalar. Registrado como falha em `tool_runs[2]` em vez de fabricar um resultado limpo. |
| Resolver próprio + Tarjan SCC | **usada — base real da verificação de ciclos** | Resolver ciente do mapa `exports`; 859 arquivos, 3.580 arestas, 0 specifiers relativos não-resolvidos, 0 deep imports contornando `exports`. SCC sobre **todos** os imports: 1 componente cíclico (13 arquivos do SDK). SCC sobre imports de **runtime** (com `import type` apagado): **0 componentes cíclicos em 790 arquivos**. |

A conclusão "zero ciclos em runtime" repousa no resolver próprio corroborado por madge — **não** em
dependency-cruiser, que nunca rodou de verdade.

### 2.5 Instrumentação de cobertura — limitação honesta

O contador mecânico de cobertura do banco **não foi avançado**: `coverage-stats` reporta 971 pendentes e
0 marcados como inspecionados. A cobertura real está atestada pelos artefatos das fases (o grafo de 859
arquivos, as citações `file:line` verificadas linha-a-linha pelos quality gates, os censos de import),
não pelo contador. Leia `coverage_pct = 0` como *instrumentação não usada*, jamais como *nada foi lido*.

### 2.6 Correções aplicadas a fases anteriores

| # | Correção | Onde estava errado |
|---|---|---|
| 1 | `looprag` publica **29** subpaths de export, não 30 (verificado: `json.load(package.json)['exports']` → 29 chaves) | `boundary_findings[14]`, `tradeoff_decisions[16]`, `system_design_findings[7]`. As conclusões dependentes seguem válidas. |
| 2 | `metric_value = -1.0` é **sentinela de "não medido"**, não medição. Nunca é renderizado como número neste relatório | `scaling_findings` 5, 11, 13, 14 |
| 3 | `ESC-12`: a métrica (`10 == 10`) contradiz a severidade `high`. O achado real é **qualitativo** — `max` não definido e ausência de `statement_timeout`. Relatamos a prosa | `scaling_findings[12]` |
| 4 | `ESC-1`: a métrica diz 2,0 round trips/documento; a prosa correta é **2×N por chunk**. Usamos a prosa | `scaling_findings[1]` |
| 5 | `DEL-4`: o comentário citado está em `pipeline/index.ts:114-116`, com os re-exports em 117-127. Citamos `114-127` | `deletion_findings[4]` |
| 6 | **Contradição fase 1 × fase 5a sobre exports: RESOLVIDA, não em aberto.** Ambas as observações estavam certas em níveis diferentes: `extraction`, `graph-store` e `wiki` **não** são subpaths declaradas em `package.json`, **e** os símbolos delas **são** publicados — `packages/core/src/domain/pipeline/index.ts:114-127` os re-exporta, com a intenção declarada no próprio comentário ("*no new package export needed*") | fase 1 (pista 3) vs. fase 5a |

### 2.7 Peso da evidência por fase

As fases não têm a mesma solidez de fundamentação, e o relatório não finge que têm. Fontes de severidade
dos 96 achados: **`consensus` 29 · `heuristic` 50 · `default` 17**.

- Fases 2 e 3 apoiam-se em fatos verificáveis mecanicamente (grafo de imports, greps exaustivos,
  defaults de biblioteca lidos em `node_modules`).
- **Fase 4** é 15 `heuristic` / 8 `consensus`. Os N+1 e o circuit breaker são consensus (Fowler, Nygard);
  os limiares de índice e memória são julgamento.
- **Fase 5a (deleção)** é 14 `heuristic` / 3 `consensus` / 1 `default` — e **os dois HIGH de maior
  impacto são `heuristic`**. Eles descrevem fatos verificados (a flag não aparece em nenhum compose ou
  workflow), mas a *severidade* atribuída é juízo profissional, não norma citável.

Cada achado abaixo carrega seu `severity_source`. Nenhuma heurística é apresentada como lei universal.

---

## 3. Inventário de módulos

48 módulos, um nível abaixo de `packages/<pkg>/src`. ✔ = `is_entry_point`.

| # | Módulo | Caminho | LOC | Arq. | API pública | Tipo de fronteira | Domínio |
|---|---|---|---:|---:|---:|---|---|
| 1 | `api-runtime-bootstrap` ✔ | `packages/api/src` | 1903 | 5 | 20 | generic_subdomain | process-bootstrap |
| 2 | `api-http-app` ✔ | `packages/api/src/server` | 721 | 1 | 2 | generic_subdomain | http-transport |
| 3 | `api-auth` | `packages/api/src/server/auth` | 457 | 6 | 23 | bounded_context | auth |
| 4 | `api-connectors` | `packages/api/src/server/connectors` | 4811 | 43 | 164 | bounded_context | connectors |
| 5 | `api-handlers` ✔ | `packages/api/src/server/handlers` | 5243 | 24 | 76 | anti_corruption_layer | http-transport |
| 6 | `api-ingest` | `packages/api/src/server/ingest` | 746 | 5 | 33 | bounded_context | ingestion |
| 7 | `api-middleware` | `packages/api/src/server/middleware` | 431 | 3 | 15 | generic_subdomain | observability |
| 8 | `api-persistence` | `packages/api/src/server/persistence` | 138 | 2 | 5 | generic_subdomain | persistence |
| 9 | `api-providers` | `packages/api/src/server/providers` | 632 | 11 | 27 | anti_corruption_layer | provider-wiring |
| 10 | `api-queue` | `packages/api/src/server/queue` | 241 | 2 | 10 | generic_subdomain | async-jobs |
| 11 | `api-shared` | `packages/api/src/server/shared` | 227 | 5 | 10 | shared_kernel | shared-kernel |
| 12 | `api-store` | `packages/api/src/server/store` | 3890 | 21 | 93 | bounded_context | persistence |
| 13 | `api-webhooks` | `packages/api/src/server/webhooks` | 891 | 7 | 28 | bounded_context | webhooks |
| 14 | `api-types` | `packages/api/src/types` | 13 | 1 | 0 | shared_kernel | shared-kernel |
| 15 | `contract-shared` | `packages/core/src/contract/_shared` | 148 | 5 | 18 | shared_kernel | contract |
| 16 | `contract-answer` | `packages/core/src/contract/answer` | 101 | 4 | 11 | shared_kernel | answers |
| 17 | `contract-chunk` | `packages/core/src/contract/chunk` | 107 | 4 | 11 | shared_kernel | chunking |
| 18 | `contract-collection` | `packages/core/src/contract/collection` | 95 | 3 | 13 | shared_kernel | collections |
| 19 | `contract-connector` | `packages/core/src/contract/connector` | 116 | 3 | 8 | shared_kernel | connectors |
| 20 | `contract-document` | `packages/core/src/contract/document` | 163 | 5 | 25 | shared_kernel | documents |
| 21 | `contract-element` | `packages/core/src/contract/element` | 95 | 3 | 15 | shared_kernel | elements |
| 22 | `contract-retrieval` | `packages/core/src/contract/retrieval` | 174 | 5 | 9 | shared_kernel | retrieval |
| 23 | `contract-webhook` | `packages/core/src/contract/webhook` | 253 | 4 | 14 | shared_kernel | webhooks |
| 24 | `domain-caches` | `packages/core/src/domain/caches` | 490 | 7 | 18 | generic_subdomain | caching |
| 25 | `domain-chunkers` | `packages/core/src/domain/chunkers` | 654 | 5 | 12 | bounded_context | chunking |
| 26 | `domain-connectors` | `packages/core/src/domain/connectors` | 340 | 2 | 1 | bounded_context | connectors |
| 27 | `domain-elements` | `packages/core/src/domain/elements` | 568 | 7 | 14 | bounded_context | elements |
| 28 | `domain-embedders` | `packages/core/src/domain/embedders` | 749 | 7 | 18 | bounded_context | embedding |
| 29 | `domain-eval` | `packages/core/src/domain/eval` | 1206 | 15 | 58 | generic_subdomain | evaluation |
| 30 | `domain-extraction` | `packages/core/src/domain/extraction` | 571 | 5 | 19 | bounded_context | graph |
| 31 | `domain-frame-sampling` | `packages/core/src/domain/frame-sampling` | 336 | 5 | 10 | generic_subdomain | media-ingestion |
| 32 | `domain-graders` | `packages/core/src/domain/graders` | 202 | 4 | 8 | generic_subdomain | evaluation |
| 33 | `domain-graph-store` | `packages/core/src/domain/graph-store` | 1084 | 5 | 29 | bounded_context | graph |
| 34 | `domain-llm-providers` | `packages/core/src/domain/llm-providers` | 613 | 5 | 14 | anti_corruption_layer | llm-providers |
| 35 | `domain-loaders` | `packages/core/src/domain/loaders` | 1959 | 22 | 28 | bounded_context | ingestion |
| 36 | `domain-pipeline` | `packages/core/src/domain/pipeline` | 1936 | 21 | 67 | bounded_context | ingestion-orchestration |
| 37 | `domain-query-classifier` | `packages/core/src/domain/query-classifier` | 258 | 5 | 9 | bounded_context | retrieval |
| 38 | `domain-query-rewriter` | `packages/core/src/domain/query-rewriter` | 85 | 4 | 7 | generic_subdomain | retrieval |
| 39 | `domain-rerankers` | `packages/core/src/domain/rerankers` | 176 | 4 | 6 | bounded_context | retrieval |
| 40 | `domain-retrievers` | `packages/core/src/domain/retrievers` | 1539 | 13 | 20 | bounded_context | retrieval |
| 41 | `domain-transcription` | `packages/core/src/domain/transcription` | 284 | 4 | 9 | anti_corruption_layer | media-ingestion |
| 42 | `domain-web-search` | `packages/core/src/domain/web-search` | 224 | 4 | 8 | anti_corruption_layer | web-search |
| 43 | `domain-wiki` | `packages/core/src/domain/wiki` | 425 | 7 | 18 | bounded_context | graph |
| 44 | `infrastructure-db` | `packages/core/src/infrastructure/db` | 808 | 2 | 1 | anti_corruption_layer | persistence |
| 45 | `mcp-server` ✔ | `packages/mcp/src` | 516 | 6 | 18 | bounded_context | mcp-tools |
| 46 | `mcp-transports` | `packages/mcp/src/transports` | 229 | 1 | 5 | generic_subdomain | http-transport |
| 47 | `sdk-client-core` ✔ | `packages/sdk/src` | 910 | 9 | 71 | bounded_context | sdk-client |
| 48 | `sdk-resources` | `packages/sdk/src/resources` | 281 | 11 | 11 | generic_subdomain | sdk-client |

Distribuição de `boundary_type`: `bounded_context` 19 · `generic_subdomain` 12 · `shared_kernel` 11 ·
`anti_corruption_layer` 6.

**Sobre a heurística de "god module" (2000 LOC) — rejeitada de propósito.** Três módulos a violam
(`api-connectors` 4811, `api-handlers` 5243, `api-store` 3890) e nenhum é um god module: são famílias de
plugin e conjuntos de repositório legitimamente particionados (~112, ~218 e ~185 LOC/arquivo). Adicionar
um connector **adiciona arquivos**, não edita os existentes. O sinal real de god module neste codebase é
por **arquivo**, não por módulo: `packages/api/src/worker.ts`, 1165 LOC, ≥ 8 responsabilidades
(`BND-2`). Registrar a rejeição da heurística é parte do trabalho — apontar esses três seria gritar lobo.

---

## 4. Achados por severidade

96 achados classificados: **critical 2 · high 23 · medium 38 · low 21 · info 12** (os 12 `info` incluem
registros deliberados de FORÇA e de heurística rejeitada — não são defeitos).

![Distribuição de severidade por dimensão](figures/severity_distribution.svg)

### 4.1 CRITICAL (2)

Ambos são N+1 clássicos, ambos `consensus` (N+1 é sempre bug — Fowler).

| ID | Título | Evidência | Remediação |
|---|---|---|---|
| **ESC-1** | Persistência de ingest emite **2 INSERTs sequenciais por chunk** dentro de uma transação aberta | `packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts:57` — o `for` abre em :57, `INSERT INTO chunks ... RETURNING id` awaited em :80, `INSERT INTO embeddings` awaited em :111, ambos **dentro** do laço, seriais, com a conexão do pool presa o tempo todo. Round trips escalam **2×N com a contagem de chunks** (a métrica gravada, 2,0, subestima o achado — ver § 2.6). | Substituir por dois statements set-based que o próprio repositório já usa: `INSERT ... RETURNING id, index` multi-linha via `unnest` para chunks, depois um `unnest` único para embeddings unido pelos ids retornados. Precedente in-tree: `graph-store.ts:126` e `community-store.ts:151` já fazem exatamente esse batching; `core/eval/scale-bench.ts:95` semeia com multi-VALUES. **O escritor de produção é o único lugar que não faz.** |
| **ESC-2** | Retriever global roda **uma query de documento representativo por community report retornado** | `packages/core/src/domain/retrievers/global-retriever.ts:98` — `for (const row of rows) { const doc = await representativeDocument(...) }`; cada chamada é um `GROUP BY` sobre `chunks JOIN documents`. Com `top_k=10` são **11 round trips seriais** no caminho sensível a latência da resposta, e a latência é aditiva porque o laço não é concorrente. | Colapsar em uma query só: passar a união de todos os `source_chunk_ids` com uma tag de report (`unnest` de dois arrays), `GROUP BY (report_id, document_id)`, escolhendo o top documento por report com `row_number() OVER (PARTITION BY report_id ORDER BY count(*) DESC, document_id)`. Um round trip extra em vez de `top_k`. |

### 4.2 HIGH (23)

| ID | Título | `file:line` | Fonte | Remediação (resumo — detalhe em § 5) |
|---|---|---|---|---|
| **BND-1** | mcp importa em runtime `looprag`, que é **devDependency** → pacote publicado quebrado no install | `packages/mcp/src/tools.ts:3` | default | Re-exportar `CONNECTOR_PROVIDERS`/`ConnectParams` pelo `looprag-sdk` **ou** promover `looprag` a `dependencies`; adicionar gate de CI com `npm pack` + install em diretório limpo + import de `dist/index.js`. |
| **EST-1** | Modo degradado sem Postgres torna `Map`s globais o sistema de registro, e o readiness segue `ready` | `packages/api/src/server/store/documents-store.ts:226` | consensus | Readiness honesta (`not_ready`/`degraded` quando pool ou queue ausentes) + `LOOPKNOWLEDGE_ALLOW_IN_MEMORY` explícito + teto de entradas nos `Map`s. **Cross-validado por `TRD-11`.** |
| **EST-6** | **Zero circuit breakers** em qualquer chamada externa (OpenAI, Anthropic, Cohere, HF, 14 APIs de connector, Tavily) | `packages/core/src/domain/embedders/_internal/execute-with-backoff.ts:32` | consensus | Um wrapper de breaker na fronteira dos adapters (máquina de estados half-open de ~40 linhas, ou `cockatiel`), chaveado por `(provider, model)` e por `provider_id`; em OPEN, falhar rápido com `ProviderUnavailableError` tipado. |
| **EST-7** | `POST /v1/answers` sem deadline e sem propagar o abort do cliente para a chamada LLM | `packages/api/src/server/handlers/answers.ts:366` | consensus | Passar `c.req.raw.signal` para `pipeline.answer` via `GenerateOptions.signal` e compor com `AbortSignal.timeout(LOOPKNOWLEDGE_ANSWER_DEADLINE_MS)`; passar `timeout` explícito ao construir `new OpenAI({...})`. A rota `/stream` já é a implementação de referência. |
| **EST-8** | Amplificação de retry: `maxRetries:2` do SDK OpenAI aninhado sob `maxRetries:3` de `executeWithBackoff` → **até 9 tentativas upstream** | `packages/core/src/domain/llm-providers/openai-llm-provider.ts:143` | consensus | Escolher **uma** camada de retry: `new OpenAI({maxRetries: 0, timeout: <explícito>})` e manter `executeWithBackoff` como política única; asseverar a contagem de tentativas e o wall-clock de pior caso em teste unitário. |
| **EST-9** | Claim de sync de connector marca `status=syncing` sem TTL e sem reaper — crash do worker trava a conexão para sempre | `packages/api/src/server/store/connections-store-pg.ts:68` | consensus | Adicionar `sync_claimed_at timestamptz`; `claimForSync` passa a aceitar `status IN (active,error) OR (syncing AND sync_claimed_at < now() - <lease>)`; heartbeat no handler. Alternativa: reusar o padrão do reconciler de webhook. |
| **EST-10** | Enqueue de ingest não é atômico com o INSERT do documento e não tem sweep de recuperação — documentos podem ficar `pending` para sempre | `packages/api/src/server/ingest/resolve-ingest.ts:158` | consensus | Espelhar o outbox de webhook: predicado de recuperação `status=pending AND metadata.job_id IS NULL AND created_at < now() - orphan_age`, sweep periódico de re-enqueue com `singletonKey=document_id`, gauge `documents_orphaned_pending`. |
| **ESC-3** | Estágio de community reports faz lookup + write de cache **por comunidade, a cada documento ingerido** — custo O(documentos × comunidades) | `packages/core/src/domain/pipeline/stages/community-reports-stage.ts:68` | consensus | Batch dos lookups de sha em `WHERE report_sha = ANY($1)` e dos writes em um `UPDATE ... FROM` com `unnest`; desacoplar a regeneração de reports do ingest por documento (job debounced por coleção). |
| **ESC-4** | Estágio de extração faz ciclo serial cache-get / LLM / cache-put / upsert **por chunk** | `packages/core/src/domain/pipeline/stages/extract-stage.ts:69` | heuristic | Pré-buscar todos os shas em um `WHERE extraction_sha = ANY($1)`; rodar as extrações faltantes com concorrência limitada (4-8 em voo) em vez de serial; flush de entidades/arestas uma vez por documento. |
| **ESC-5** | `GET /v1/documents` pagina **em JavaScript** sobre um `SELECT` sem limite do workspace inteiro | `packages/api/src/server/handlers/documents.ts:593` | consensus | Empurrar `limit/offset` (ou keyset em `created_at,id`) para o SQL, como `collections-store-pg.ts:133` já faz; projeção explícita excluindo `metadata.raw_content`; `X-Total-Count` de um `count(*)` separado. |
| **ESC-6** | `documents.list()` sem `LIMIT` e sem índice em `(workspace_id, created_at)` — seq scan + sort externo em 4 handlers | `packages/api/src/server/store/documents-store-pg.ts:136` | heuristic | `ListDocumentsOptions.limit/cursor` empurrados para o SQL; `CREATE INDEX documents_ws_created ON documents (workspace_id, created_at DESC, id)` e `documents_collection_id ON documents (collection_id)`. |
| **ESC-7** | Retrieval vetorial filtra por `chunks.collection_id`/`workspace_id`, que o índice HNSW não consegue servir; `chunks.collection_id` **não tem índice nenhum** | `packages/core/src/domain/retrievers/_internal/build-retrieve-sql.ts:55` | consensus | Denormalizar `workspace_id` e `collection_id` em `embeddings` (chunks já denormaliza pelo mesmo motivo) e construir índices HNSW parciais/compostos por escopo de tenant; no mínimo `CREATE INDEX chunks_collection_id ON chunks (collection_id, id)`. Fixar pgvector ≥ 0.8, habilitar `hnsw.iterative_scan = relaxed_order` e `SET LOCAL hnsw.ef_search` explícito por query. |
| **ESC-8** | `graph_communities.embedding`, `graph_entities.embedding` e `graph_community_reports.embedding` sem índice vetorial — retrieval global é seq scan exato | `packages/core/src/domain/retrievers/global-retriever.ts:81` | heuristic | `CREATE INDEX ... USING hnsw (embedding vector_cosine_ops)` em `graph_communities` e `graph_community_reports` quando a contagem de comunidades passar de alguns milhares. Abaixo disso, **documentar o scan exato como deliberado** — em 1k linhas ele genuinamente ganha do ANN. |
| **ESC-9** | CTE recursivo do graph-retriever junta `graph_edges` em `(src OR dst)` com só `src` indexado, e o walk não tem guarda de ciclo | `packages/core/src/domain/retrievers/graph-retriever.ts:90` | heuristic | `CREATE INDEX graph_edges_workspace_dst ON graph_edges (workspace_id, dst_entity_id)` para o `OR` virar `BitmapOr`; reescrever o termo recursivo como `UNION` sobre uma CTE de adjacência normalizada, ou carregar um array de caminho e filtrar `NOT (next = ANY(path))`; `LIMIT` de fronteira por nível para entidades hub. |
| **ESC-10** | Detecção de comunidades Louvain sobre a coleção inteira roda **síncrona no event loop, uma vez por documento ingerido** | `packages/core/src/domain/pipeline/stages/communities-stage.ts:73` | consensus | (1) Parar de re-clusterizar por documento: job pg-boss debounced por coleção, custo O(corpus) em vez de O(documentos × corpus). (2) Trocar a varredura aninhada por comunidade por uma passada única que agrupa arestas por `(srcCommunity, dstCommunity)` num `Map` — de O(comunidades × arestas) para O(arestas). (3) Se a detecção ficar in-process, rodar em `worker_thread` para o event loop seguir servindo o poll de status. |
| **ESC-11** | Parsing de PDF/OCR/office/vídeo roda **dentro do handler HTTP de upload**, antes de o job existir | `packages/api/src/server/handlers/documents-write.ts:106` | consensus | Mover o parsing para trás da fila: persistir os bytes crus (object store ou linha de staging) e deixar o worker rodar `fileToChunks`/`fileToText`. Se o fail-fast 422 no upload precisar ficar, restringi-lo a MIMEs baratos (txt/md/csv) e rotear pdf/office/vídeo/hi_res para o worker. Checar `Content-Length` **antes** de `arrayBuffer()`. |
| **ESC-12** | `pg.Pool` compartilhado deixa `max` no default do driver (10) e não define `statement_timeout`/`query_timeout` | `packages/api/src/server.ts:66` | consensus | Tornar `max` explícito e específico por papel (`LOOPKNOWLEDGE_PG_POOL_MAX`; API ≈ 4× vCPU, worker dimensionado por `LOOPKNOWLEDGE_INGEST_BATCH_SIZE + 2`), definir `statement_timeout` curto na API e mais longo no worker; verificar que a soma dos `max` de todos os processos cabe em `max_connections`, ou pôr pgbouncer em modo transaction. *(A métrica gravada contradiz a severidade — ver § 2.6; o achado é qualitativo.)* |
| **ESC-13** | `embedBatch` envia **todos os chunks de um documento como uma única requisição OpenAI**, sem sub-batching | `packages/core/src/domain/embedders/openai-embedder.ts:217` | heuristic | Sub-batchear dentro de `embedBatch` por contagem de inputs (≤ 2048, configurável) **e** por tokens acumulados (≤ ~250k), emitindo os sub-lotes com concorrência limitada e concatenando preservando a ordem (a guarda de paridade em `embed-stage.ts:57` já protege a correção). Cobrar o token bucket por tokens estimados, não 1 por chamada. |
| **ESC-14** | `POST /v1/wiki/agent/run` concatena **todos** os documentos da coleção numa string e extrai na thread da requisição | `packages/api/src/server/handlers/documents.ts:217` | heuristic | Transformar em job enfileirado (202 + run id) com o worker fazendo streaming página a página para o extractor; limitar explicitamente os bytes totais de origem e responder 413 acima disso; batchear a criação de drafts em vez de um `createOrReturnCached` sequencial por draft. |
| **DEL-1** | Todo o substrato de ingest GraphRAG (~2700 LOC + 4 famílias de tabelas) atrás de uma cadeia de **4 flags aninhadas ligada em ZERO configs de deploy** | `packages/api/src/worker.ts:834` | **heuristic** | Decidir explicitamente por ROADMAP-v8: (a) ligar `LOOPKNOWLEDGE_GRAPH_EXTRACTION` num deploy real e adicionar job em `integration.yml` que rode `pnpm --filter looprag test:integration` com as flags, dando um consumidor vivo ao substrato; ou (b) colapsar as 4 flags em um único `LOOPKNOWLEDGE_GRAPHRAG` com data de sunset e ADR registrando o plano de deleção. |
| **DEL-2** | Estratégias públicas `graph` e `global` são anunciadas no enum do OpenAPI mas **sempre caem para `vector`** em todo deploy | `packages/core/src/contract/retrieval/strategy.ts:8` | **heuristic** | Tornar o no-op observável e limitado: (1) WARN de startup + campo/cabeçalho na resposta quando `graph|global` for pedido num deploy sem extração; (2) ou responder **501 `graph_retrieval_not_configured`** em vez de substituir silenciosamente (fail-clear, Regra 8); (3) marcar os dois valores de enum como `@deprecated` com release de sunset caso o v8 não os ligue. |
| **DEL-3** | Excisar o substrato GraphRAG exige edições coordenadas em **10+ módulos** e uma quebra semver-major do npm | `packages/core/src/domain/pipeline/index.ts:117` | heuristic | Introduzir uma costura única: um port `GraphSubsystem` montado uma vez na composition root da api (`app.ts` + `worker.ts`) e injetado, de forma que deletar seja "apagar o adapter + apagar uma linha de wiring". Mover as factories de graph-store/extraction do barril `./pipeline` para uma subpath `looprag/graph`, para a fronteira pública coincidir com a fronteira de deleção. |
| **TRD-11** | `LOOPKNOWLEDGE_PG_URI` ausente degrada a API inteira para stores in-memory com só um `console.warn`, e o readiness ainda diz `ready` | `packages/api/src/server.ts:57` | consensus | Exigir `LOOPKNOWLEDGE_ALLOW_EPHEMERAL_STORE=1` (ou `NODE_ENV != production`) para tomar o caminho in-memory e **recusar o boot** caso contrário; no mínimo, `/readyz` reportar estado distinto de degradado. **ADR-0010.** Cross-validado por `EST-1`. |

### 4.3 MEDIUM (38), LOW (21), INFO (12)

Detalhados por dimensão em § 5. Resumo por dimensão:

| Dimensão | critical | high | medium | low | info | total |
|---|---:|---:|---:|---:|---:|---:|
| Fronteiras & DDD | 0 | 1 | 6 | 6 | 5 | 18 |
| Fluxo de dados & estado | 0 | 6 | 7 | 2 | 0 | 15 |
| Prontidão para escala | 2 | 12 | 6 | 3 | 0 | 23 |
| Segurança de deleção | 0 | 3 | 12 | 3 | 0 | 18 |
| Trade-offs & pragmatismo | 0 | 1 | 7 | 7 | 7 | 22 |
| **Total** | **2** | **23** | **38** | **21** | **12** | **96** |

---

## 5. Achados por dimensão

### 5.0 O que este codebase faz bem — crédito com a mesma precisão dos defeitos

Um relatório que só lista problemas está incompleto. Estas são propriedades **verificadas**, não
cortesias:

1. **A fronteira de `exports` está mecanicamente intacta (`BND-14`, info).** O resolver próprio sobre 859
   arquivos / 3.580 arestas encontrou **260 arestas cross-package, das quais 0 são relativas e 0 resolvem
   para um caminho fora do mapa `exports` do pacote alvo**. madge corrobora: a run de `api` pula
   exatamente 24 specifiers, todos subpaths `looprag/*`. É a propriedade estrutural de maior valor
   do codebase: `core` pode refatorar qualquer arquivo que não esteja atrás de uma subpath declarada sem
   coordenar com `api`/`sdk`/`mcp`, e a superfície revisável de uma quebra é **um objeto JSON**, não um
   grep. É isso que segura a dimensão de fronteiras fora da faixa de reprovação.

2. **Zero ciclos em runtime.** SCC de Tarjan sobre todos os imports acha 1 componente cíclico (13
   arquivos do SDK); apagando as arestas `import type`, **0 componentes em 790 arquivos**. O único ciclo é
   type-only, é a forma canônica *client-owns-resources* dos SDKs da OpenAI e da Stripe, e não pode
   travar, nem produzir módulo meio-inicializado, nem quebrar live-binding de ESM (`BND-8`, low).

3. **DIP na persistência é exemplar (`BND-15`, info).** Os **20** imports de valor do drizzle em
   `packages/api/src` vivem, todos, em arquivos `*-pg.ts`. Handlers veem pg-boss só como tipo (4 imports
   type-only, 0 de valor) e **zero** imports de drizzle. Cada agregado entrega o par `X-store.ts`
   (interface + implementação in-memory) e `X-store-pg.ts` — 10 agregados, repository-per-aggregate de
   manual, com um test double de brinde. E: 0 arestas de `core/src/domain/**` para
   `core/src/infrastructure/**`, 0 arestas saindo de `core/src/contract/**`, 0 ocorrências de `hono` em
   `packages/core/src`. As duas falhas que esta auditoria mais procura — tipos de ORM vazando para o
   transporte e domínio conhecendo HTTP — estão **ambas ausentes**, e não por sorte: a convenção `*-pg.ts`
   torna a fronteira verificável em um comando.

4. **O caminho de webhooks é completo (`FLX-10`, `FLX-11`, `FLX-12`).** Outbox (linha em
   `webhook_deliveries` gravada **primeiro**) → `queue.send` com `singletonKey` + `singletonSeconds=120`
   para dedup → `retryLimit 5` / `retryDelay 2` / `retryBackoff` / `expireInSeconds 60` /
   `deadLetter=webhook_delivery_dlq` → `stampEnqueued` só no sucesso do send → reconciler de 30s
   recuperando linhas sem stamp. Mais assinatura HMAC, `AbortSignal.timeout(15s)`, `redirect: manual` e
   checagem SSRF no sender. É o único dos quatro caminhos principais que fecha a janela de crash — e é o
   modelo que ingest e connector sync deveriam copiar (é literalmente a remediação de `EST-9` e `EST-10`).

5. **Idempotência de ingest em três eixos com recuperação de corrida.** `resolveIngest` resolve por
   precedência `sha256` / `idempotency_key` / `external_id`, **com recuperação de corrida 23505**
   (`FLX-1`). No worker há fencing de job: re-fetch do documento por estágio (cerca de `deleting` e de
   supersessão por re-ingest), `AbortController` com poll de status de 500ms, checkpoint por estágio e um
   CAS fenced para `ready` (`FLX-2`). Isso é trabalho de concorrência sério, feito de propósito.

6. **Ausência deliberada de distribuição prematura (`TRD-7`, `TRD-8`, `TRD-9`).** Postgres em vez de
   Redis para o cache de resposta (`cache-store-pg.ts`, zero dependência nova, reusa o pool existente);
   pg-boss em vez de um broker; Postgres+pgvector como substrato único para relacional, vetor **e** grafo,
   com Neo4j e Apache AGE rejeitados **por prova a partir de quatro implementações de referência clonadas**
   (MS graphrag não embarca dependência de Neo4j; LightRAG mantém vetores de entidade/relação em tabelas
   pgvector comuns) — e a contra-evidência honesta (o exemplo do cocoindex *usa* Neo4j) é declarada em vez
   de omitida. Dois processos, um repositório, um Postgres: o mínimo que compra escala independente e
   isolamento de crash do ingest, sem se disfarçar de microserviços.

7. **Um registro de decisão acima do que se vê.** `ADR 0006` enuncia **sete pontos desconfirmatórios
   ANTES** de qualquer evidência a favor — incluindo que a métrica vencedora é um proxy sem gold, que o
   vector ainda ganha em `recall_at_k` (0,7167 × 0,3667), que o classificador acerta 50,0%, e que a
   barreira de "sem regressão" é vazia porque ambos os braços pontuam 0,00. `ADR 0003` resolve um achado
   de auditoria **recusando-se a agir**: rejeita extrair um quinto pacote para ~30 LOC e 2 consumidores,
   por Rule-of-3 + YAGNI, com gatilho de revisão explícito. O SDK zero-dependência foi verificado contra
   `openai-node` e `stripe-node` — ambos com zero dependências de runtime — **antes** de escrever uma
   linha (`TRD-14`). E o harness de eval + dogfood (14,5k LOC contra 38k de produção) foi avaliado como
   candidato a over-engineering e **rejeitado como achado** (`SIS-10`): para um produto cujo valor é
   qualidade de retrieval, o harness *é* a base de evidência — foi ele que produziu os números que
   mantêm o time honesto e foi ele que pegou um defeito real de produção (o 422 do fallback).

O padrão: **as decisões que passaram por um ciclo de discovery são excelentes; as que nasceram dentro da
implementação não passaram por nenhum** — fallback in-memory, import estático do `openai`, substituição
silenciosa de cache, invisibilidade no re-ingest. A lacuna é de **cobertura**, não de capacidade
(`SIS-9`).

---

### 5a. Fronteiras & DDD — 18 achados (1 high · 6 medium · 6 low · 5 info)

Fontes: 15 `default`, 3 `heuristic`. Nenhum `consensus` — é a fase com a proveniência de threshold mais
fraca, e isso está registrado.

Categorias: `cross_boundary_import` 5 · `leaky_abstraction` 4 · `no_boundary_violations` 3 (registros de
FORÇA) · `god_module` 2 · `circular_dependency` 1 · `missing_interface` 1 · `shared_mutable_state` 1 ·
`tight_coupling` 1.

**HIGH — `BND-1`** já detalhado em § 1 e § 4.2. O ponto que merece repetição: a causa-raiz é `BND-10`
(low), o barril `contract/index.ts` com 8 de 9 fatias. `import { CONNECTOR_PROVIDERS } from 'looprag'`
falha em build enquanto o padrão idêntico funciona para as 8 irmãs — então o primeiro autor a bater nisso
pega outro caminho de import em vez de consertar o barril. Foi exatamente o que aconteceu. Verificado que
**não** é contorno de colisão de nomes: nenhum identificador exportado de `contract/connector` colide com
irmãos. Remediação: `export * from './connector/index.js';` em posição alfabética, mais um teste de drift
que enumera os diretórios de `src/contract/` e exige que todo um com `index.ts` esteja re-exportado.

**MEDIUM (6):**

- **`BND-2`** — `packages/api/src/worker.ts:759`, 1165 LOC, o maior arquivo de produção do repositório
  (próximo: `schema.ts` 807, `app.ts` 720), com ≥ 8 responsabilidades distintas: contratos de payload,
  lógica de supersessão de documento, poll de status para corridas de cancel/delete, o handler de ingest,
  registro do worker pg-boss, redação de credenciais, factory de connector + OAuth para 12 provedores, e
  `bootWorker` com o parse fail-fast de 6 flags `LOOPKNOWLEDGE_GRAPH_*`. Uma composition root **pode** ter alto
  fan-out — é o trabalho dela — mas **não pode** também ser dona de lógica de domínio. Classificado como
  medium e não high: dependências **são** injetadas (`BootWorkerDeps`/`loadModules`) e `worker.test.ts`
  tem 39KB, ou seja, está bem testado — só mal particionado. Remediação: mover as regras de ingest para
  `server/ingest/`, o factory de connector para `server/connectors/connector-factory.ts`, o parse das 6
  flags para `server/shared/graph-flags.ts` com a cadeia de requisitos asseverada num lugar só; alvo
  < 400 LOC, **antes** do próximo connector ou flag de grafo.
- **`BND-3`** — `domain-llm-providers` alcança `domain-embedders/_internal/`
  (`anthropic-llm-provider.ts:19`, `openai-llm-provider.ts:34`). É a **única** violação cross-module de
  `_internal` em produção em 859 arquivos, e é auto-documentada: a ADR D5 pré-comprometeu o gatilho exato
  de limpeza — a chegada de um 3º consumidor, previsto como `createAnthropicLlmProvider`. **O gatilho
  disparou** (`ef71e67`, 2026-06-24) e a migração nunca foi feita. Ver também `DEL-18`, o mesmo fato pela
  lente de deleção. Remediação: mover `execute-with-backoff.ts` para `core/src/_shared/_internal/`,
  atualizar os 4 call sites num PR, apagar a nota de deferral, e adicionar regra `no-restricted-imports`
  banindo specifiers `**/_internal/**` que atravessem `../` para fora do módulo dono.
- **`BND-4`** — o barril `looprag/pipeline` contrabandeia `graph-store` + `extraction` + `wiki` para
  fora de `core`, admitidamente para evitar editar `package.json`
  (`pipeline/index.ts:114-127`, comentário: *"no new package export needed"*). O mapa de `exports` é a
  **única** fronteira aplicada deste repositório, e ela é perfeita; este barril a desarma em silêncio.
  Consequências: (a) semver — uma quebra em `graph-store` vira quebra de `looprag/pipeline` sem sinal
  algum; (b) descoberta — quem procura a API de grafo não acha subpath e conclui razoavelmente que é
  privada; (c) o motivo declarado é economizar uma edição no `package.json`, que é a correção mais barata
  possível.
- **`BND-5`** — `pg.Pool`, um tipo concreto de driver de terceiros, está na API pública publicada de
  `looprag/retrievers` e `/pipeline` (`retrievers/types.ts:49`; mesma forma em `pipeline/types.ts`).
  15 arquivos de `core/src/domain` importam `pg` ou `pgvector` direto. É trade-off deliberado e registrado
  (`retrievers/types.ts:10`, "D4"), então o achado é sobre consequência, não culpa: todo consumidor fica
  amarrado ao node-postgres, não há costura para substituir o store, e não existe retriever in-memory para
  testes de consumidor. Remediação recomendada **sem arrancar `pg`**: (a) estreitar a superfície para um
  port estrutural mínimo (`interface SqlExecutor { query<T>(text, values?): Promise<{rows: T[]}> }`) que
  `pg.Pool` satisfaz estruturalmente — consumidores seguem passando um Pool, mas o tipo publicado deixa de
  referenciar o pacote `pg` e a lib ganha um test double; (b) escrever a ADR que hoje só existe como
  comentário de cabeçalho.
- **`BND-6`** — semáforo singleton mutável de processo em uma folha de biblioteca publicada
  (`ffmpeg-frame-sampler.ts:44`), semeado preguiçosamente de `process.env`, sem costura de reset. O
  singleton é a resposta **correta** ao issue #82 (um gate por instância não limita fan-out de processo),
  então o achado é sobre empacotamento: o teto fica congelado no que o ambiente do primeiro chamador
  disse, e não há reset exportado — qualquer teste que exercite o caminho default muta estado de módulo
  para todos os testes seguintes do mesmo worker, o que viola a regra de testes do próprio projeto. É a
  **única** ligação mutável em escopo de módulo em todo `packages/*/src`; as outras 26 coleções de escopo
  de módulo são `Set`s de lookup congelados.
- **`BND-7`** — a factory de `pg.Pool` mora dentro do entrypoint HTTP, e o worker importa dinamicamente
  `./server.js` (`worker.ts:771`), sendo impedido de subir um listener HTTP apenas por uma guarda de
  `process.argv[1]`. A boa notícia primeiro: os dois processos **compartilham** o helper, então não há
  drift de configuração. O problema é a localização — um efeito colateral de módulo inteiro separando dois
  processos, defendido por uma comparação de string. E `api-persistence` existe exatamente para isso, com
  138 LOC.

**LOW (6):** `BND-8` (o SCC type-only do SDK, com a recomendação explícita de que o gate de CI falhe só em
ciclos de **runtime**, para não treinar o time a ignorar relatório vermelho); `BND-9` (`api-store`
importa valor de `api-ingest` e `api-auth`, invertendo a direção de camada — `assertTransition` e
`hashApiKey` são puras e o grafo de runtime segue acíclico, por isso low, mas a direção deve ser escolha
consciente e não drift); `BND-10` (o barril de contrato — causa-raiz do HIGH, **corrija primeiro**);
`BND-11` (tipos `$inferSelect` do drizzle em assinaturas exportadas de `_mapRow`, em 2 dos 10 adapters —
os outros 8 mapeiam inline, então nem a convenção é clara); `BND-12` (folhas de biblioteca lendo
`process.env` direto — 6 leituras ambientes em `core/src`; é o padrão convencional de SDK, mas a superfície
de configuração de `core` fica invisível nos tipos, e o pacote `api` já demonstra o padrão melhor no mesmo
repositório); `BND-13` (arquivo de teste alcançando `_internal` de outro módulo).

**INFO (5) — registros deliberados:** `BND-14` e `BND-15` são os registros de FORÇA descritos em § 5.0.
`BND-16` rejeita a heurística de 2000 LOC (ver § 3). `BND-17` rejeita a heurística de acoplamento de 0,30:
ela dispara em 6 módulos, mas 5 são composição/transporte **por desenho** — sinalizar `api-providers` a
0,91 seria sinalizá-lo por fazer o trabalho dele. A observação que carrega peso é a **inversa**: **nenhum
módulo folha/domínio do codebase passa de 0,30** (`api-connectors` 0,17, `api-store` 0,21,
`domain-retrievers` 0,25, `domain-loaders` 0,08, `domain-embedders` 0,09, `domain-graph-store` 0,08,
`api-auth` 0,05, `infrastructure-db` 0,00), que é exatamente o resultado desejado. `BND-18` registra duas
pistas da fase 1 **refutadas**: `handlers/_internal` nunca é cruzado (o suposto hit cross-module era
artefato de grep — a substring `_internal` dentro do nome de teste `..._redirect_to_internal_host`), e
`worker-stage-executor.ts` está corretamente posicionado (composição pertence à aplicação, não à
biblioteca). Registrar pistas refutadas evita que sejam re-levantadas a cada ciclo e evita refactor à toa.

---

### 5b. Fluxo de dados & estado — 18 fluxos + 15 achados (6 high · 7 medium · 2 low)

Fontes: 7 `consensus`, 7 `heuristic`, 1 `default` — a melhor proveniência de threshold de todas as fases,
com Nygard citado nominalmente para o achado de retry-sem-breaker.

![Mapa dos caminhos de dados principais](figures/data_flow_map.svg)

**Os 18 fluxos** dividem-se em `http_sync` 9 · `db_query` 3 · `queue` 3 · `http_async` 2 ·
`direct_call` 1. Postura de resiliência agregada: **backpressure em 5/18 · circuit breaker em 0/18 ·
rate limiter em 8/18 · retry em 7/18**. O zero na coluna de circuit breaker é o número mais eloquente
desta dimensão.

**Os 6 HIGH** estão em § 4.2 (`EST-1`, `EST-6`, `EST-7`, `EST-8`, `EST-9`, `EST-10`). Vale destacar a
assimetria interna que os torna tão acionáveis: em **três** deles o repositório já contém a solução
correta em outro lugar. `/v1/answers/stream` já propaga o abort do cliente (`answers-stream.ts:175`) e a
rota irmã não. O caminho de webhook já tem outbox + reconciler e o de ingest não. `openai-transcription-provider.ts`
já define `maxRetries` e `timeout` explícitos, provando que o time conhece o knob que falta nos outros
dois. Não são capacidades ausentes; são inconsistências.

**MEDIUM (7):**

- **`EST-2`** — o rate limiter é um RPM uniforme por chave, sem peso por rota e sem teto de concorrência
  no trabalho LLM em voo. `GET /v1/collections` e `POST /v1/answers` bebem do mesmo balde de 60 req/min,
  mas um é leitura de linha sub-milissegundo e o outro é de segundos a minutos de tempo de LLM pago. E
  RPM **não limita concorrência**: 60 respostas/min de 60s cada significam 60 simultâneas em voo, cada
  uma segurando um slot de event loop, aquisições do pool e quota de provedor. Nota adicional: o limiter é
  por processo, então N réplicas multiplicam o teto efetivo.
- **`EST-3`** — INSERTs de analytics fire-and-forget ilimitados disputando o pool com o caminho de
  requisição. Todo answer/retrieval destaca um `void recordAnalyticsSafe(...)` com seu próprio INSERT: sem
  batching, sem buffer, sem teto de in-flight. Combinado com o pool sem `max` e sem `statement_timeout`
  (`ESC-12`), o esgotamento de pool se apresenta como **parada total da API** em vez de shed de carga.
- **`EST-4`** — o cache de resposta in-process é limitado por **contagem de entradas** (10k) enquanto os
  tamanhos de entrada variam ~5 ordens de grandeza. Uma entrada `__sem_index__` guarda até 50 embeddings de
  1536 floats (~600KB por namespace); 10.000 dessas são múltiplos GB de heap num processo cujo limite foi
  raciocinado como contagem. E como o epoch da coleção faz parte do namespace, um workspace que re-ingere
  com frequência cunha namespaces novos continuamente.
- **`EST-5`** — o `Map` de sessões streamable-HTTP do MCP tem teto rígido (1024) mas **nenhuma varredura
  por idle-TTL**. Entradas só saem por `transport.onclose`. Um cliente que cai sem shutdown limpo (sleep
  do laptop, partição de rede, kill de contêiner) deixa sessão residente. Acumuladas 1024 zumbis, o
  transporte rejeita toda sessão nova e o servidor MCP fica efetivamente fora do ar até reiniciar: o teto
  converte um vazamento transitório em travamento permanente.
- **`EST-11`** — `connector_sync` e `ingest_document` herdam silenciosamente o `expireInSeconds=900` default
  do pg-boss, e `connector_sync` também herda `retryLimit=2` / `retryDelay=0`. Ambos são jobs longos que
  podem legitimamente passar de 15 minutos. O pg-boss expira o job com o handler ainda rodando e, para
  `connector_sync`, o retenta **imediatamente**. Só o CAS de claim no banco impede syncs concorrentes
  duplicados — a camada de fila não dá essa garantia. `webhook_delivery` ganhou um conjunto de opções
  explícito e bem raciocinado; esses dois não.
- **`EST-12`** — o SDK não tem timeout default: `init.signal` só é setado quando o chamador passa um. O
  servidor MCP nunca passa, então uma chamada de `ask` herda só os timeouts de transporte da undici (5
  minutos). Combinado com a lacuna no servidor (`EST-7`), um único provedor degradado segura chamador **e**
  servidor por minutos.
- **`EST-13`** — o sync de connector itera uma lista de fontes ilimitada e só avança o cursor no **final**:
  um 429 na fonte 9.999 de 10.000 vira a conexão para `error` mantendo o cursor original, e a próxima
  execução re-busca e re-hasheia as 10.000. Com o job expirando em 15 minutos (default), um corpus grande
  pode chegar a um estado em que **nenhuma execução jamais completa**.

**LOW (2):** `EST-14` (read-modify-write sem CAS no índice do cache semântico — perde entradas sob
concorrência; consequência é taxa de acerto menor, não dado errado, e a feature é off por default);
`EST-15` (o reconciler de webhook roda em **toda** réplica da API sem eleição de líder — a correção é
preservada pelo dedup de `singletonKey`, mas a carga de banco escala com contagem de réplicas em vez de
volume de órfãos; recomendação: `pg_try_advisory_lock` ou mover o reconciler para o processo worker, que é
o singleton natural para trabalho de fundo).

---

### 5c. Prontidão para escala — 23 achados (2 critical · 12 high · 6 medium · 3 low)

Fontes: **15 `heuristic` / 8 `consensus`** — a fase repousa mais em julgamento do que as fases 2 e 3, e o
quality gate 3 (0,84) foi o mais baixo por higiene de métrica, não por fabricação: ambos os CRITICAL foram
verificados linha a linha contra a fonte.

Categorias: `blocking_io_in_hot_path` 4 · `memory_inefficiency` 4 · `missing_index` 4 · `n_plus_one_query`
4 · `unbounded_query` 3 · `missing_connection_pool` 1 · `missing_pagination` 1 · `missing_rate_limiter` 1
· `premature_distribution` 1.

Os 2 CRITICAL estão em § 4.1 e os 12 HIGH em § 4.2. O padrão que os une: **o custo de ingest é
super-linear no tamanho do corpus.** `ESC-3` é O(documentos × comunidades); `ESC-10` re-clusteriza a
coleção inteira, sincronamente, uma vez por documento — O(N × E(N)) — bloqueando o event loop inclusive
para o poll de cancelamento de 500ms que deveria estar detectando abortos. Um corpus 10× maior custa ~100×
mais trabalho de detecção de comunidade. Nenhum desses caminhos é exercitado em deploy nenhum hoje
(ver § 5d), o que é ao mesmo tempo o motivo de não terem sido notados e o motivo de a remediação ser
barata agora.

**MEDIUM (6):**

- **`ESC-15`** — o texto completo do documento é duplicado em `documents.metadata.raw_content` (jsonb) ao
  lado da tabela `chunks`. Dobra o armazenamento do corpus e, como `metadata` é selecionado por `SELECT *`,
  todo SELECT em `documents` — inclusive a listagem sem limite e o re-fetch por estágio do worker, que roda
  a cada estágio **e a cada 500ms pelo poll de status** — arrasta o corpo inteiro pelo fio e faz detoast.
- **`ESC-16`** — tabelas de telemetria e cache crescem para sempre: `query_events`, `ingest_events`,
  `webhook_deliveries`, `cache_entries`, todas append-only, sem poda em lugar nenhum. O caso mais agudo é
  `cache_entries`: o TTL é aplicado **preguiçosamente na leitura** e o índice `cache_entries_expires` existe
  **especificamente para suportar uma varredura** — mas nenhum código jamais faz DELETE de linhas expiradas.
  Um índice construído para um job que não existe.
- **`ESC-17`** — o rate limit ignora custo de endpoint, e chamadas LLM de saída não têm limiter nenhum
  (só embeddings passam pelo token bucket). O ingest pode disparar chamadas LLM concorrentes ilimitadas
  contra a quota de um provedor.
- **`ESC-18`** — `graph_community_members` sem índice em `community_id`: ambos os joins de listagem de
  reports degradam para hash join sobre a tabela inteira, a cada documento ingerido. *Crédito devido:* esse
  store já **evita** o N+1 óbvio — membros e relações vêm em exatamente 2 queries set-based costuradas em
  JS, e `replaceCommunities` usa multi-VALUES + `unnest`. A lacuna é só o índice de suporte.
- **`ESC-20`** — retrieval keyword/híbrido ordena por `ts_rank` sobre **todo** match de FTS, sem teto de
  candidatos. O índice GIN serve o `@@`, mas `ORDER BY ts_rank(...)` não pode ser assistido por índice:
  o Postgres computa `ts_rank` para cada linha que casa e ordena o conjunto inteiro antes do LIMIT. Roda
  concorrente ao caminho vetorial em toda query híbrida — e engole a falha com `.catch(() => [])`, de modo
  que um timeout ali degrada em silêncio.
- **`ESC-21`** — o sync de connector é estritamente serial: um fetch de rede mais vários round trips de
  banco por fonte, nada sobreposto. O wall-clock de um sync é a **soma** de cada round trip remoto. A
  serialização é deliberada e documentada ("*Process one source at a time (bounds memory — EC-2)*"), o que
  é honesto, mas é um teto rígido de throughput, não um botão de ajuste.

**LOW (3):** `ESC-22` (o poll de status de 500ms por job faz `SELECT *` em `documents`, arrastando o
`raw_content` inteiro a 2N queries/s de puro overhead — a guarda de reentrância e o try/catch estão
corretos, então é custo, não correção); `ESC-23` (analytics escreve um INSERT não batcheado por query e por
ingest); e **`ESC-19`**, que merece leitura completa.

**`ESC-19` — o inverso de distribuição prematura, e o crédito vem primeiro.** O time construiu um harness
de escala HNSW de verdade: recall@k contra ground truth de KNN exato via `SET LOCAL enable_indexscan=off`,
p50/p95, ajuste log-linear, projeção com piso de r². Escolheu Postgres para o cache de resposta em vez de
adicionar Redis, e pg-boss em vez de um broker. **A ressalva honesta já está no artefato.** O achado é que
o veredito registrado `ON_TRACK` repousa em n = 1000/2000/4000 — três ordens de grandeza abaixo de onde o
recall HNSW e o comportamento de scan filtrado realmente mudam. Em 4k linhas o planner quase certamente
ignorou o índice HNSW por completo (o p95 **cai** de 33,8ms em n=2000 para 4,9ms em n=4000, o que é
mudança de plano, não lei de escala), e o ajuste de latência tem r²=0,363 com inclinação negativa —
corretamente reportado como projeção nula. Ou seja: **o caminho ANN de que o produto inteiro depende está,
pela própria evidência do codebase, não medido em escala de produção.** Remediação: rodar `scale-bench` em
`SCALE_BENCH_SCALES=100000,1000000,5000000` em hardware de produção antes de qualquer afirmação de
capacidade, e estender `annIds()` para incluir o predicado `workspace_id`, de modo que o benchmark meça a
**forma filtrada** que a produção emite (`build-retrieve-sql.ts:69`) em vez da não filtrada.

---

### 5d. Segurança de deleção — 18 achados (3 high · 12 medium · 3 low)

Fontes: **14 `heuristic` / 3 `consensus` / 1 `default`** — e **os dois HIGH de maior impacto (`DEL-1`,
`DEL-2`) são `heuristic`**. Os fatos por trás deles são verificados (o quality gate confirmou de forma
independente **0 ocorrências** de `LOOPKNOWLEDGE_GRAPH` em `docker-compose.yaml`, `docker-compose.deploy.yml`,
`ci.yml` e `integration.yml`); a **severidade** é juízo profissional, não norma citável. Esta é a dimensão
de nota mais baixa (2,0/5) e também a de fundamentação mais dependente de julgamento — as duas coisas
precisam ser lidas juntas.

Categorias: `dead_feature_path` 5 · `tangled_module` 4 · `zombie_dependency` 3 ·
`missing_deprecation_marker` 2 · `missing_feature_toggle` 2 · `stale_feature_flag` 2.

Os 3 HIGH (`DEL-1`, `DEL-2`, `DEL-3`) estão em § 4.2. Juntos eles contam uma história única: **~2700 LOC
de domínio, 4 famílias de tabelas, 2 valores de enum público e 3 dependências de runtime existem para uma
capacidade que não executa em ambiente deployado nenhum, e cuja remoção custa 10+ módulos e uma quebra
semver-major.** Deletabilidade é o teste de modularidade, e é ela que está reprovando aqui — não a
qualidade do código do GraphRAG, que é boa.

**MEDIUM (12), agrupados:**

*Fronteira pública ≠ fronteira de deleção.* `DEL-4` — o barril `./pipeline` vaza deliberadamente 3 módulos
não declarados (25 símbolos de `wiki`, `graph-store`, `extraction`) para a API pública do npm, com o
comentário admitindo o contorno (`pipeline/index.ts:114-127`); e `files: [src/**/*.ts]` embarca as fontes
de todo jeito. `DEL-9` — `looprag/eval` (1206 LOC, 15 arquivos, 58 símbolos exportados) é subpath
pública publicada com **zero importadores de produção**: alcançável só por harnesses de eval e testes. Um
harness de eval não é achado; **um módulo de produção publicado alcançável apenas por um harness de eval
é** — e ele carrega toda a maquinaria de veredito dos gates v5/v6/v7/v8, ou seja, andaime de experimento
publicado como API de produto.

*Dependências zumbi.* `DEL-5` — `graphology`, `graphology-communities-louvain` e `seedrandom` estão em
`dependencies` (não `optionalDependencies`), então toda instalação de `looprag` e toda imagem
deployada paga o custo de instalação e de auditoria. O único importador é `community-detection.ts`, que só
roda com `graphExtraction && LOOPKNOWLEDGE_GRAPH_COMMUNITIES` — condição satisfeita em zero configs. Contraste:
`openai`/`@anthropic-ai/sdk`/`cohere-ai` estão em `optionalDependencies` e são selecionados por variáveis
documentadas e exercitadas. `DEL-6` — `@huggingface/transformers` existe apenas para `createLocalReranker`,
que **nunca foi executado em lugar nenhum** deste repositório: o teste unitário do *seletor* assevera que
um objeto não-stub é retornado, mas nunca chama `.rerank()`. O download do modelo, o código de tensores e
o tratamento de erro estão inteiramente não exercitados — é código de produção não testado que dispararia
na primeira vez que um operador setasse a variável.

*Caminhos mortos e no-ops silenciosos.* `DEL-7` — `rerank=true` é capacidade documentada da API que
resolve para passthrough identidade em todo deploy: `rerank_score === score`, ordenação inalterada, e
nenhum header, log ou métrica distingue rerank real de stub. Uma review anterior (`r4-api-reranking`,
2026-06-22) já exigiu a correção; **ela segue aberta 33 dias depois, rastreada apenas num arquivo de
review**. `DEL-8` — `selectExtractor` (entregável M6 do ROADMAP-v7, a Strategy de extractor por coleção)
é literalmente **inalcançável** da api: exportado de `extraction/index.ts` mas não re-exportado pelo
`./pipeline`, que é a única subpath por onde a api chega ao módulo. Em produção o extractor é escolhido por
uma flag global única, então a Strategy por coleção tem zero chamadores e o `CollectionRichnessSignal` que
ela consome nunca é computado.

*Ausência de kill switch em superfícies novas.* `DEL-12` — o feed de LINK-graph do wiki é **explicitamente
sempre ligado** (`worker-stage-executor.ts:300-306`, comentário: *"ALWAYS-ON (NOT gated on
graphExtraction)"*, com `graphStore` roscado incondicionalmente em `worker.ts:886-888`), enviado em
2026-07-17 — 8 dias atrás, exatamente a janela em que um kill switch mais importa. Sua única mitigação é
um try/catch que loga e continua, o que **esconde** a falha em vez de parar a escrita. `DEL-13` —
`POST /v1/wiki/agent/run` é endpoint de escrita com fan-out ilimitado, também de 8 dias atrás: uma chamada
autenticada lê todos os documentos da coleção, concatena, extrai sobre o corpus inteiro e cria até 100
documentos **e** enfileira até 100 jobs de ingest em laço sequencial. Sem rate limit específico, sem guarda
de concorrência, sem dry-run, sem toggle. O único portão é o escopo `rag:write`, que todo cliente de
escrita já tem. É a forma clássica de coisa que pagina às 2h.

*Higiene de flag.* `DEL-14` — `LOOPKNOWLEDGE_SEMANTIC_CACHE` tem 31 dias (acima do limiar de 30 dias, fonte
`default`, LaunchDarkly), está off em todo ambiente, e sua **pré-condição documentada de habilitação nunca
é executada por CI**: o gate de faithfulness existe em `core/tests/integration/caches/`, mas a suíte
`test:integration` do `core` não é rodada por workflow nenhum (`ci.yml` roda `typecheck`+`test`+`build`;
`integration.yml` roda só o filtro `looprag-api`). A pré-condição é, portanto, **infalseável** — a
flag nunca pode ser promovida com responsabilidade.

*Registro duplicado que já driftou.* `DEL-17` — o registro de provedores de connector existe
independentemente em três superfícies: o enum `CONNECTOR_PROVIDERS` do contrato, os registros de rota em
`handlers/connectors.ts`, e a cadeia de dispatch do worker. **Já driftou**: a api registra
`/v1/connectors/{confluence,jira}/connect` e o worker constrói ambos, mas nenhum dos dois está em
`CONNECTOR_PROVIDERS` — que o MCP usa como enum zod e o SDK usa para tipar `ConnectParams`. Resultado: dois
connectors inteiramente construídos e mantidos (9 módulos Atlassian) são **inalcançáveis a partir dos dois
clientes tipados que este produto publica**. E `connect-params.test.ts:75` fixa `toHaveLength(12)`,
travando o drift. `DEL-18` é `BND-3` pela lente de deleção.

**LOW (3):** `DEL-11` — **zero anotações `@deprecated` em todo o codebase** (`grep -rn @deprecated
--include=*.ts` retorna 0), apesar de 8 gerações de roadmap e de 10+ superfícies auto-declaradas legadas em
comentário de prosa (`filter-composer.ts:81`, `stub-embedder.ts:7`, `pipeline/index.ts:75`,
`vector-retriever.ts:200`, quatro colunas legadas em `schema.ts`, etc.). Um codebase que rodou v1..v8 com
gates GO/NO-GO repetidos e nunca marcou um símbolo como deprecated não é um codebase sem comportamento
superado — é um em que o comportamento superado é **invisível para ferramentas**. É o mecanismo pelo qual
o resíduo de GraphRAG se acumulou. `DEL-15` — nenhum dos 14 toggles `LOOPKNOWLEDGE_*` que mudam comportamento
carrega data de sunset, dono ou issue de limpeza; o repositório **distingue rigorosamente** knobs
permanentes de toggles de release/experimento, mas só em prosa. `DEL-16` — `@types/hast` declarado como
dependência de runtime da api sendo types-only (o `core` o classifica como devDependency; os dois pacotes
discordam). `DEL-10` — `Pipeline.ingest`/`ingestImpl` é auto-descrito como "superfície de compatibilidade
R1.5", tem zero chamadores de produção, e não carrega marcador `@deprecated`; o mesmo vale para
`Pipeline.query`.

---

### 5e. Trade-offs & pragmatismo — 22 decisões (1 high · 7 medium · 7 low · 7 info) + 10 achados consolidados

Fontes: 11 `consensus` / 11 `heuristic`. **16 das 22 decisões estão documentadas**; 6 não.
Dimensões avaliadas: `complexity_vs_simplicity` 9 · `consistency_model` 3 · `error_handling_strategy` 3 ·
`sync_vs_async` 3 · `cache_strategy` 2 · `monolith_vs_microservice` 1 · `sql_vs_nosql` 1.

Esta é, junto com Fronteiras, a dimensão mais forte — e o motivo está em § 5.0 item 7. Os 7 `info` **não
são vazios**: são registros deliberados de decisões que passariam num design review sem modificação
(`TRD-6` analytics fire-and-forget com alternativas nomeadas e refinado durante review; `TRD-8`
Postgres+pgvector contra Neo4j/AGE, provado a partir de referências clonadas; `TRD-9` o cache de três
camadas com invalidação por epoch, **honesto** ao dizer que dois dos quatro desenhos não têm precedente
externo em vez de fantasiá-los como emprestados; `TRD-12` o fail-fast 503 da fila — o template a copiar
para consertar `TRD-11`; `TRD-14` o SDK zero-dependência; `TRD-18` o harness de eval; `TRD-21` a
duplicação de `pg-errors` **deliberadamente não extraída**, exemplo de manual de resolver um achado de
auditoria como decisão documentada em vez de como código).

**O HIGH (`TRD-11`)** é o mesmo defeito que `EST-1`, alcançado por raia independente — ver § 1 e ADR-0010.

**MEDIUM (7):** `TRD-1`, `TRD-2` e `TRD-3` são as três lacunas de modelo de consistência, consolidadas em
`SIS-1` e endereçadas por ADR-0007/0008/0009. `TRD-4` e `TRD-5` são a extração síncrona no upload e a
assimetria de superfícies de ingest que dela decorre — risco MEDIUM **aceito e registrado** com mitigações
(teto de bytes, timeout de ffmpeg, orçamento de frames) e um "async-worker transcription é followup"
explícito; o problema é que o followup não aterrissou enquanto a superfície crescia (vídeo, hi-res,
connectors), então o risco aceito está **envelhecendo** (`SIS-5`), e produziu uma assimetria de correção
concreta: `detectPdfOcrGap` estruturalmente não roda no caminho de URL nem nos de connector. `TRD-15` é o
GraphRAG sem critério de kill (ADR-0011). `TRD-19` é o contrato quebrado de `optionalDependencies` do
`openai` (ADR-0012).

**LOW (7):** entre eles `TRD-10` (`LOOPKNOWLEDGE_CACHE=postgres` degrada silenciosamente para in-memory sem
aviso, embora `resolveCache` já aceite um `logger` e os dois resolvers irmãos avisem no mesmo tipo de
degrade — a correção é **uma linha**, consistente com padrão estabelecido); `TRD-16` (2 das 29 subpaths
publicadas — `./contract` e `./eval` — não têm importador nenhum no workspace; o time aplica o teste certo
em outro lugar, `build-retrieve-sql.ts:15` fica em `_internal` justamente por ter "zero external
consumer"); `TRD-22` (citações ADR load-bearing em código de produção apontando para um plano rotacionado
para fora do repositório — defeito de proveniência, não decisão perdida; a prosa sobrevive em
`packages/api/ROADMAP.md:75-77`); `TRD-7` (dois processos, worker fixado em 1 réplica — restrição de MVP
explícita e registrada, com o trabalho de scale-out nomeado em backlog); `TRD-13` (`retryLimit: 0` no
ingest com retry manual por endpoint, diferenciando corretamente transiente recuperável de falha
determinística); `TRD-17` (o split de quatro pacotes, com ADR 0003 recusando um quinto); `TRD-20`
(amplitude multi-provider deliberadamente contida — "dois embedders ao mesmo tempo é YAGNI" — com a
consequência de correção, vetores de modelos diferentes serem incomparáveis, **fechada por guarda de
identidade** em vez de deixada como armadilha).

---

## 6. Scoring card

![Radar das cinco dimensões](figures/dimension_scores.svg)

| Dimensão | Nota | Peso | Contribuição | Achado determinante |
|---|:---:|:---:|:---:|---|
| **Fronteiras & DDD** | **4,0 / 5** | 25% | 1,00 | 260/260 arestas cross-package através de subpath declarada, 0 ciclos de runtime, DIP exemplar na persistência — contra 1 HIGH (`BND-1`) cujo artefato publicado está quebrado, e um barril (`BND-4`) que desarma a única fronteira aplicada. |
| **Fluxo de dados & estado** | **3,0 / 5** | 25% | 0,75 | O caminho de webhooks é de qualidade de referência (outbox+dedup+DLQ+reconciler) e a idempotência de ingest é séria — mas **0 de 18 fluxos** têm circuit breaker, o caminho de resposta não tem deadline, e o enqueue de ingest não é atômico nem reconciliado. |
| **Prontidão para escala** | **2,5 / 5** | 20% | 0,50 | 2 N+1 CRITICAL verificados na fonte, 12 HIGH, custo de ingest super-linear no corpus, e o caminho ANN de que o produto depende **não medido acima de 4.000 linhas** pela própria evidência do repositório (`ESC-19`). |
| **Segurança de deleção** | **2,0 / 5** | 15% | 0,30 | ~2700 LOC + 4 famílias de tabelas + 3 deps de runtime atrás de flags ligadas em **zero** deploys; remover custa 10+ módulos e semver-major; **zero** `@deprecated` em todo o codebase; nenhum toggle com sunset. |
| **Trade-offs & pragmatismo** | **4,0 / 5** | 15% | 0,60 | 16/22 decisões documentadas com alternativas rejeitadas nomeadas; ADR 0006 declara 7 pontos desconfirmatórios antes dos confirmatórios; ADR 0003 resolve um achado recusando-se a agir — contra 6 decisões não documentadas nascidas dentro da implementação. |
| **Média ponderada** | **3,15 / 5** | 100% | **3,15** | (média simples: **3,10** — a ponderação não carrega a conclusão) |

**Escala (citada por extenso, conforme contrato):**

| Nota | Significado |
|:---:|---|
| **5** | Excelente — um Staff engineer aprovaria sem comentários |
| **4** | Bom — problemas menores, todos documentados |
| **3** | Aceitável — lacunas conhecidas, com plano de mitigação |
| **2** | Parcial — lacunas significativas afetando manutenibilidade |
| **1** | Rudimentar — padrões fundamentais ausentes |
| **0** | Ausente — dimensão não endereçada |

**Justificativa dos pesos.** looprag é um serviço de data-plane multi-tenant pré-1.0 que **também**
publica três artefatos npm. Fronteiras (25%) e Fluxo/Estado (25%) recebem o maior peso porque são,
respectivamente, o que determina o custo de mudança de um workspace publicado e o que determina o
comportamento sob falha de um serviço que depende de provedores externos pagos — as duas coisas que mais
custam caro para corrigir depois. Escala recebe 20%: importa muito, mas o produto ainda não opera em
escala onde os achados mordam, e a remediação é local. Deleção (15%) e Trade-offs (15%) recebem menos não
por serem menos importantes em absoluto, mas porque seus custos são de **velocidade futura** e não de
correção presente. Nenhuma redistribuição plausível de pesos move a nota para fora da faixa 3,0-3,2 — a
conclusão é robusta à escolha.

**Nenhuma nota foi ajustada** em relação ao que as fases acordaram.

---

## 7. Prioridades de refactor

Ranqueadas por (severidade × blast radius × esforço). "Esforço" é estimativa de engenharia, não medição.

| # | Ação | Dimensão | Achados | Severidade | Blast radius | Esforço | Impacto |
|:---:|---|---|---|:---:|---|:---:|:---:|
| **1** | **Consertar o artefato publicado do mcp.** Re-exportar `CONNECTOR_PROVIDERS`/`ConnectParams` pelo `looprag-sdk` (ou promover `looprag` a `dependencies`) **e** adicionar `export * from './connector/index.js'` ao barril de contrato. Fechar com gate de CI: `npm pack` + install do tarball em diretório limpo + import de `dist/index.js`. | Fronteiras | `BND-1`, `BND-10` | high | Todo consumidor externo de `looprag-mcp` — o pacote não importa | **Baixo** (1-2 linhas + 1 job) | **Alto** |
| **2** | **Tornar o degrade sem Postgres explícito e a readiness honesta.** Opt-in `LOOPKNOWLEDGE_ALLOW_EPHEMERAL_STORE=1` (ou `NODE_ENV != production`), recusa de boot caso contrário, `/readyz` reportando degradado, teto de entradas nos `Map`s. Copiar a forma do 503 `queue_unavailable` que a fila já implementa. | Fluxo/Estado + Trade-offs | `EST-1`, `TRD-11`, `SIS-2` | high (**2 raias independentes**) | Perda **total** de dados, com 200 no probe e 2xx nas escritas | **Baixo** | **Alto** |
| **3** | **Fechar a resiliência das chamadas externas.** Um circuit breaker na fronteira dos adapters de provedor; escolher **uma** camada de retry (`maxRetries: 0` no SDK OpenAI + `timeout` explícito); propagar `c.req.raw.signal` para `pipeline.answer` composto com `AbortSignal.timeout`. A rota `/answers/stream` já é a referência a copiar. | Fluxo/Estado | `EST-6`, `EST-7`, `EST-8`, `EST-12` | high ×4, todos `consensus` | Todo caminho de resposta e todo caminho de ingest, para 4 provedores LLM + 14 APIs de connector | **Médio** | **Alto** |
| **4** | **Eliminar os dois N+1 CRITICAL e dimensionar o pool.** Batching por `unnest` na escrita de chunks+embeddings (o padrão já existe em `graph-store.ts:126`); colapsar o laço de documento representativo do retriever global numa query com window function; `max` explícito por papel + `statement_timeout`. | Escala | `ESC-1`, `ESC-2`, `ESC-12` | critical ×2 + high | Throughput de ingest e latência p95 de resposta; o pool de 10 é compartilhado por retrieval, cache, analytics e auth | **Médio** | **Alto** |
| **5** | **Índices do caminho quente.** Denormalizar `workspace_id`/`collection_id` em `embeddings` e construir HNSW por escopo de tenant; `chunks_collection_id`; `graph_edges_workspace_dst`; índices vetoriais em `graph_communities`/`graph_community_reports`; `hnsw.ef_search` explícito por query. | Escala | `ESC-7`, `ESC-8`, `ESC-9`, `ESC-18` | high ×4 | Toda operação de retrieval de todo tenant | **Médio-alto** (migrações + denormalização) | **Alto** |

**Próxima onda** (ordem sugerida, sem tabela para não inflar): decidir o GraphRAG por ADR de critério de
kill + introduzir a costura `GraphSubsystem` (`DEL-1`/`DEL-2`/`DEL-3`, ADR-0011 — é o item de maior LOC do
relatório e o custo de saída cresce a cada release); mover o parsing de PDF/OCR/vídeo para trás da fila
(`ESC-11`); lease + reaper no claim de sync de connector (`EST-9`) e outbox/reconciler no enqueue de
ingest (`EST-10`) — ambos copiando o caminho de webhook; paginação em SQL para `documents`
(`ESC-5`/`ESC-6`); parar de re-clusterizar Louvain por documento (`ESC-10`); particionar `worker.ts`
(`BND-2`); executar a migração que a ADR D5 já especificou (`BND-3`/`DEL-18`); kill switches nas duas
superfícies de wiki de 8 dias (`DEL-12`/`DEL-13`); adotar `@deprecated` + sunset de toggles
(`DEL-11`/`DEL-15`); derivar as três superfícies de registro de connector de `CONNECTOR_PROVIDERS`
(`DEL-17`); e rodar `scale-bench` em escala de produção antes de qualquer afirmação de capacidade
(`ESC-19`).

---

## 8. Sugestões de ADR

Seis decisões carregam `suggests_adr = 1`. Os rascunhos MADR 3.0 completos estão em `adr/`, um arquivo por
ADR. Resumo:

| Arquivo | Título | Origem | Severidade |
|---|---|---|:---:|
| [`adr/0007-modelo-de-consistencia-de-ingest.md`](adr/0007-modelo-de-consistencia-de-ingest.md) | Modelo de consistência publicado para o ingest assíncrono | `TRD-1` / `SIS-1` | medium |
| [`adr/0008-indice-de-grafo-derivado-best-effort.md`](adr/0008-indice-de-grafo-derivado-best-effort.md) | O índice de grafo/comunidades é derivado e best-effort, com divergência observável | `TRD-2` | medium |
| [`adr/0009-reingest-delete-then-rebuild.md`](adr/0009-reingest-delete-then-rebuild.md) | Re-ingest usa delete-then-rebuild; a janela de invisibilidade é declarada | `TRD-3` | medium |
| [`adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`](adr/0010-in-memory-store-fallback-precisa-de-opt-in.md) | O fallback in-memory exige opt-in explícito e readiness honesta | `TRD-11` / `EST-1` / `SIS-2` | **high** |
| [`adr/0011-criterio-de-kill-do-graphrag.md`](adr/0011-criterio-de-kill-do-graphrag.md) | Critério de kill para o stack GraphRAG | `TRD-15` / `SIS-4` | medium |
| [`adr/0012-contrato-de-optional-dependencies.md`](adr/0012-contrato-de-optional-dependencies.md) | O contrato de `optionalDependencies` precisa valer para `openai` | `TRD-19` / `SIS-3` | medium |

A numeração continua a série existente do repositório (`.claude/knowledge-base/adrs/` hoje tem 0001 e
0003-0006; **0002 está ausente** e deveria ser investigado — ver `SIS-8`).

---

## 9. O que NÃO foi analisado — limitações honestas

Agregado das seções "could not verify" das cinco fases. Nada abaixo é hipótese sobre o código; é
declaração do que a auditoria **não pôde** determinar.

**Sem Postgres vivo — logo, zero `EXPLAIN ANALYZE`.** Todo achado de índice e de plano de query (`ESC-6`,
`ESC-7`, `ESC-8`, `ESC-9`, `ESC-18`, `ESC-20`) é derivado de **leitura de SQL contra DDL de migração**, não
de plano real. As afirmações sobre seq scan, hash join e abandono de índice HNSW pelo planner são
previsões bem fundamentadas, não medições. Antes de agir na prioridade 5, valide cada uma com
`EXPLAIN (ANALYZE, BUFFERS)` sobre dados representativos.

**Cardinalidades reais desconhecidas.** Não sabemos quantos documentos, chunks, entidades, comunidades ou
workspaces existem em produção. Vários achados mudam de severidade com esse número: `ESC-8` (o scan exato
sobre comunidades **genuinamente ganha** do ANN abaixo de ~1k linhas), `ESC-16` (retenção só importa
depois de certo volume), `ESC-19` (o benchmark n=4000 pode ou não estar longe da realidade). O relatório
assume crescimento; se o produto opera e vai continuar operando em corpus pequeno, a nota de Escala é
pessimista.

**Topologia de deploy fora do repositório.** Quantas réplicas de API rodam? Existe pgbouncer? Qual é o
`max_connections` do Postgres? Há um gateway com timeout à frente? Isso determina se `ESC-12` é aperto ou
esgotamento, se `EST-15` (reconciler sem eleição de líder) é ruído ou carga real, e se `EST-2` (limiter por
processo) já está multiplicado por N. As respostas moram em `loop-console`/`loopscale-workspace`, fora do alvo
desta auditoria.

**Valores de flag em produção desconhecidos.** A fase 5a verificou que as flags `LOOPKNOWLEDGE_GRAPH_*` não
aparecem em `docker-compose.yaml`, `docker-compose.deploy.yml`, `ci.yml` nem `integration.yml` — o que é
forte, mas **não é o mesmo** que verificar as variáveis de ambiente de um deployment vivo. Se algum
ambiente as define por fora (secret de plataforma, manifesto de Helm, ArgoCD), a leitura de "caminho
morto" de `DEL-1`/`DEL-2` enfraquece proporcionalmente. Confirme antes de agir na ADR-0011.

**Análise estática não vê acoplamento por fila, schema ou ambiente.** O grafo de imports não captura: dois
módulos acoplados por escreverem a mesma tabela; um produtor e um consumidor acoplados pela forma do
payload de um job pg-boss; módulos acoplados por lerem a mesma variável `LOOPKNOWLEDGE_*`. `infrastructure-db`
aparece com acoplamento cross-boundary **0,00** porque não importa ninguém — mas o arquivo `schema.ts` de
807 LOC é o contrato de dados compartilhado entre `api-store` e `domain-graph-store`, e essa é uma aresta
real que este método não enxerga. Leia as notas de acoplamento como piso, nunca como teto.

**Sem execução: nada foi rodado.** Nenhum teste, nenhum benchmark, nenhum `pnpm build`, nenhum cenário de
dogfood. As afirmações sobre suítes de teste vêm de leitura de arquivos e de configuração de workflow.

**dependency-cruiser não rodou** (§ 2.4). A verificação de ciclos repousa em madge + um resolver próprio.
Ambos concordam, mas é uma corroboração a menos do que o planejado.

**Contador de cobertura não avançado** (§ 2.5) — `coverage_pct = 0` significa instrumentação não usada.

**Fase 5a é predominantemente heurística** (§ 2.7) — 14 de 18, incluindo os dois HIGH de maior impacto.
Os **fatos** foram verificados de forma independente pelo quality gate; as **severidades** são julgamento.

---

## 10. Legenda de fontes de threshold

Dez thresholds registrados no banco: **`consensus` 4 · `heuristic` 5 · `default` 1.**

| Threshold | Valor | Fonte | Procedência |
|---|:---:|:---:|---|
| `n_plus_one_threshold` | 1 | **consensus** | N+1 é sempre bug (Martin Fowler; consenso da indústria) |
| `connection_pool_min` | 1 | **consensus** | Pooling de conexão é obrigatório em multi-tenant |
| `circuit_breaker_required` | 1 | **consensus** | Chamadas a serviço externo precisam de circuit breaker (Michael Nygard, *Release It!*) |
| `queue_for_spikes` | 1 | **consensus** | Endpoints sujeitos a pico precisam de desacoplamento por fila (AWS Well-Architected) |
| `feature_flag_max_age_days` | 30 | **default** | Ciclo de vida default de feature flag (LaunchDarkly) |
| `module_loc` | 2000 | *heuristic* | Folclore; sem fonte forte. **Rejeitado para este codebase** — ver `BND-16` |
| `public_api_size` | 20 | *heuristic* | Máximo de exports públicos por módulo antes de dividir |
| `file_count_per_module` | 30 | *heuristic* | Teto de arquivos por módulo |
| `max_sync_chain_depth` | 3 | *heuristic* | Cadeias síncronas acima de 3 saltos arriscam falha em cascata |
| `bounded_context_coupling` | 0,30 | *heuristic* | Razão de import cross-boundary > 30% indica abstração vazando. **Rejeitado para 5 dos 6 módulos que disparam** — ver `BND-17` |

**Como ler as três fontes:**

- **`consensus`** — norma da indústria com fonte nomeável e citável. Discordar exige argumento.
- **`default`** — valor default de uma ferramenta ou plataforma reconhecida, adotado por falta de razão
  para diferir. Ajustável com justificativa.
- **`heuristic`** — julgamento profissional. Descreve fato verificado, mas a **severidade** é opinião
  informada. Duas heurísticas foram explicitamente **rejeitadas** neste relatório após inspeção
  (`module_loc` e `bounded_context_coupling`), e as rejeições estão registradas como achados `info`.
  Registrar a rejeição é tão parte do trabalho quanto registrar o disparo.

Fontes de severidade dos 96 achados classificados: **`consensus` 29 · `heuristic` 50 · `default` 17**.
Por fase: fronteiras 15/3/0 (default/heuristic/consensus) · fluxo-estado 1/7/7 · escala 0/15/8 ·
deleção 1/14/3 · trade-offs 0/11/11. Nenhuma heurística é apresentada como lei universal.

---

## Anexos

- `figures/dimension_scores.svg` — radar das 5 dimensões
- `figures/severity_distribution.svg` — barras empilhadas por dimensão × severidade
- `figures/data_flow_map.svg` — os quatro caminhos de dados principais
- `adr/0007..0012` — rascunhos MADR 3.0 para as 6 decisões com `suggests_adr = 1`
- `system-design.db` — banco fonte de todos os números deste relatório
