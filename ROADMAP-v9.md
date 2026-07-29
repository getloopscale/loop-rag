# ROADMAP v9 — Remediação da auditoria de system design (pagar a dívida medida)

> Roadmap de remediação derivado de uma auditoria Staff-level de system design executada em
> **2026-07-25** sobre `packages/` (48 módulos, 981 arquivos, ~38k LOC de produção). A auditoria
> produziu **106 achados persistidos com evidência `file:line`** e uma nota ponderada de **3,15/5**
> (Boundaries 4,0 · Data Flow & State 3,0 · Scaling 2,5 · Deletion 2,0 · Trade-offs 4,0).
> Os quatro quality gates passaram (0,84–0,92) e os dez achados mais graves tiveram arquivo e linha
> abertos e verificados um a um: **nenhuma evidência fabricada**.
> Relatório completo: `system-design-output/final_report.md`.
> Este roadmap cobre o corte **critical + high + medium (60 achados)**. Os `low`/`info` ficam de fora
> por decisão explícita de escopo — vários `info` são registros que REFUTAM leads, não defeitos.
> Conduzido por `cycle-roadmap` → `cycle-auto-plan` (um passe completo discover→plan→implement→review→release
> por milestone).

> **Format contract** (per `.claude/rules/cycle-roadmap.md`): cada milestone é `## M<N> — [ ] <name>`
> com Objective + Definition of Done + Dependencies. O plano que implementa carrega `milestone_id: M<N>`
> no frontmatter; `cycle-release` vira `[ ] → [x]` pós-merge e escreve
> `.claude/knowledge-base/roadmap-runs/v9-M<N>-{date}.md` (milestones do v9 vivem NESTE arquivo, não em
> `ROADMAP.md` — vire com `--roadmap ROADMAP-v9.md`, ou manualmente com o arquivo de auditoria roadmap-runs
> como v5/v6/v7/v8 fizeram).

> **Kind:** sucessor de remediação de `ROADMAP-v8.md` (Corpus-scale global-sensemaking — COMPLETE + RELEASED,
> M0-M8 todos `[x]`). Diferente de v2…v8, este roadmap **não persegue capacidade nova**: ele paga dívida
> técnica medida. Autorado em 2026-07-25 a partir da auditoria `/loop-system-design --mode full`.

## Por que v9, por que agora

v2…v8 foram roadmaps de **capacidade** — cada um adicionou superfície de produto (Self-RAG, conectores,
GraphRAG, wiki OKF, escala de corpus). Nenhum deles teve como objetivo declarado a saúde estrutural do que
já existia. A auditoria de 2026-07-25 mediu essa saúde pela primeira vez e o resultado é bom em desenho e
irregular em execução:

1. **Existe um defeito que já está publicado.** `packages/mcp` importa `@usetheo/rag` em runtime, mas
   `@usetheo/rag` é `devDependency` do pacote. O vazamento está no artefato buildado
   (`packages/mcp/dist/tools.js:1`), então qualquer consumidor que instale `@usetheo/rag-mcp` do registry
   morre com `ERR_MODULE_NOT_FOUND` no import. É invisível localmente porque o hoisting do pnpm resolve a
   devDependency dentro do workspace — nenhum teste, typecheck ou job de CI consegue enxergar.
2. **Existe um modo de perda silenciosa de dados.** Sem `THEORAG_PG_URI`, o processo sobe, troca oito
   repositórios por `Map` em memória, **passa no readiness probe** (`db:'skipped'` → 200), aceita escritas
   e devolve 2xx — sinalizado só por um `console.warn`, que é exatamente o output que plataforma de
   container descarta. Este achado foi levantado de forma **independente por duas raias da auditoria**
   (fluxo de dados e trade-offs), o que é evidência mais forte que qualquer uma sozinha.
3. **O write path primário do produto está no teto.** `insert-chunks-embeddings.ts:57` faz 2 INSERTs
   seriais **por chunk** dentro de uma transação segurando 1 das 10 conexões do pool (`max` nunca setado).
   A leitura aguenta 10x com trabalho de índice; a escrita não aguenta.
4. **O rigor é aplicado de forma desigual, não ausente.** O caminho de webhooks é referência (outbox →
   dedup por `singletonKey` → retry com backoff → DLQ → reconciler); o caminho de ingest, que é o write
   path primário, não tem outbox nem reconciler. `/v1/answers/stream` propaga `AbortSignal`;
   `/v1/answers` não. `webhook_delivery` tem `SendOptions` afinado à mão; `connector_sync` não passa
   opção nenhuma. O padrão certo já existe no repo — falta aplicá-lo onde ainda não foi.
5. **O codebase sabe somar e nunca demonstrou que sabe subtrair.** Zero anotações `@deprecated` em 981
   arquivos e 8 gerações de roadmap. ~2700 LOC de GraphRAG que não executam em ambiente nenhum nem em job
   de CI algum. Duas das cinco estratégias públicas de retrieval são no-op silencioso.

v9 não muda a disciplina de honestidade de v5-v8: nada é declarado corrigido sem medida, todo achado
fechado exige evidência (EXPLAIN ANALYZE, teste de regressão, benchmark antes/depois), e um milestone que
descobre que o achado era falso positivo **fecha registrando a refutação** — isso é resultado de primeira
classe, não fracasso.

### Explicitamente fora de escopo

- **Achados `low` e `info` da auditoria (46 dos 106).** Corte de severidade decidido no escopo deste
  roadmap. Vários registros `info` são refutações de leads (ex.: a heurística de `god_module` rejeitada com
  evidência para `api-connectors`), onde não há o que corrigir. Eles permanecem no banco
  (`system-design-output/system-design.db`) para uma varredura futura.
- **Scale-out horizontal / tier de ingest distribuído.** Herdado do v8. v9 é explicitamente
  **vertical-first**: a auditoria creditou a ausência deliberada de distribuição prematura (Postgres no
  lugar de Redis, pg-boss no lugar de broker) como acerto, e v9 não a desfaz. Distribuir só depois que um
  nó bem provisionado provar estar no teto **com medida**.
- **Reescrita arquitetural.** Nenhum achado exige redesenho. A auditoria foi explícita: os gaps são
  concentrados, não sistêmicos, e todos são corrigíveis dentro da arquitetura atual.
- **Retrieval agêntico / multi-hop orquestrado.** theo-rag permanece uma primitiva mensurável de chamada
  única; v9 é remediação, não expansão de superfície.
- **Otimização sem medida prévia.** Todo milestone de performance carrega baseline medido no DoD. Sem
  baseline, o milestone não fecha — a auditoria não conseguiu rodar `EXPLAIN ANALYZE` (sem Postgres vivo)
  e essa lacuna é fechada aqui, não herdada.

### Restrições rígidas

- **Evidência antes de fechamento (Regra 3).** Todo achado marcado resolvido carrega prova executável:
  teste de regressão que falhava antes, `EXPLAIN ANALYZE` real, ou benchmark antes/depois. "Corrigi e os
  testes passam" não fecha achado — a própria auditoria registrou `dependency-cruiser` como **inutilizável**
  em vez de fabricar um passe limpo, e v9 herda esse padrão.
- **Nenhuma correção pode remover teste, validação, error handling, segurança ou acessibilidade**
  (`.claude/rules/parsimony-ladder.md` § Never on the chopping block). Um argumento de parcimônia que
  enfraquece correção é violação da Regra 3, não vitória.
- **Toda quebra de contrato público exige ADR + bump semver correspondente.** M2 é quebra semver-major
  declarada; nenhuma outra quebra pública entra sem ADR.
- **Um milestone, um release cut.** Nenhum milestone acumula duas dimensões de risco não relacionadas.
- **Os seis rascunhos MADR 3.0 já produzidos pela auditoria** (`system-design-output/adr/0007…0012`) são
  insumo, não decisão: cada um é promovido a `.claude/knowledge-base/adrs/` pelo milestone que o consome,
  revisado, não copiado.

### North-star

**Uma re-execução de `/loop-system-design --mode full --severity-threshold medium` sobre `packages/`
ao final do v9 devolve ZERO achados `critical` e ZERO `high`, com a nota ponderada subindo de 3,15
para ≥ 4,0/5 — e cada dimensão que ainda não chegar a 4,0 tem a lacuna residual declarada com evidência,
não escondida.** Guardrails satélite: nenhuma dimensão regride abaixo da nota de 2026-07-25 (Boundaries
4,0 e Trade-offs 4,0 são pisos, não tetos); a suíte de testes e a cobertura não caem em nenhum milestone.

---

## M0 — [x] Consertar o pacote publicado + honrar o contrato de dependências opcionais

**Objective:** Fechar o único defeito da auditoria que **já está quebrado para quem instala do registry**,
e o contrato de `optionalDependencies` que é falso hoje. `packages/mcp/src/tools.ts:3` importa
`CONNECTOR_PROVIDERS` como valor de `@usetheo/rag` (consumido em `tools.ts:198` via
`z.enum(CONNECTOR_PROVIDERS)`), mas `@usetheo/rag` está em `devDependencies` do mcp — e o especificador
não resolvível já está em `packages/mcp/dist/tools.js:1`. A causa-raiz é o barrel
`packages/core/src/contract/index.ts`, que re-exporta 8 das 9 slices e omite justamente `connector`.
Em paralelo, `openai` é declarado opcional mas importado **estaticamente** a partir de barrels públicos
(`openai-embedder.ts:29`, `openai-llm-provider.ts:32`, `openai-transcription-provider.ts:14`), enquanto
seis irmãos usam `await import` — um `pnpm install --no-optional` quebra no import do barrel. Fecha também
a deriva do registry de conectores duplicado em 3 superfícies (`confluence` e `jira` inalcançáveis pelo
SDK e pelo MCP).

**Definition of Done:**
- [ ] `pnpm pack` de `@usetheo/rag-mcp` seguido de instalação limpa **fora do workspace** (sem hoisting do pnpm) inicia o servidor MCP sem `ERR_MODULE_NOT_FOUND` — teste executado, output committado. [BND-1]
- [ ] `@usetheo/rag-sdk` declara as dependências que seus `.d.ts` publicados exigem: 10 arquivos type-importam 8 subpaths `@usetheo/rag/contract/*` com `dependencies: {}`, o que dá **10× TS2307** num consumidor real. Runtime-limpo, tipo-quebrado. [defeito NOVO — fora dos 106 da auditoria]
- [ ] `packages/core/src/contract/index.ts` exporta as 9 slices (inclui `connector`) OU a decisão de mantê-lo em 8 é registrada em ADR com o motivo — a omissão silenciosa acaba. [BND-10 — `low`, mas é a causa-raiz de BND-1; entra por ser metade da prioridade #1 do relatório]
- [ ] `pnpm install --no-optional` seguido de import de cada barrel público de `@usetheo/rag` não lança — provado por job de CI, não por inspeção. `openai` passa a ser `await import` como seus seis irmãos, OU sai de `optionalDependencies` para `dependencies` (a auditoria não decide qual; a ADR decide). [SIS-3]
- [ ] O registry de provedores de conector tem **uma única fonte de verdade**; `confluence` e `jira` ficam alcançáveis pelo SDK e pelo MCP, ou são removidos do enum público. Teste de contrato prova que as 3 superfícies não podem divergir de novo. [DEL-17]
- [ ] ADR promovida de `system-design-output/adr/0012-contrato-de-optional-dependencies.md`.
- [ ] Wiring triad: job de CI que empacota e instala limpo os **3 pacotes publicáveis** (`api` é `private`); teste de contrato do registry; a falha de packaging é observável no CI. O gate primário é um **linter estático de dependência dev-vs-prod** — o discover mediu que ele pega os três defeitos-alvo numa passada, sem precisar publicar, enquanto publint/attw **não** pegam BND-1.

> **Emenda ao DoD — 2026-07-25, pós-discover** (`.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md`, SHIPPABLE 94,3). Três correções medidas, registradas em vez de editadas em silêncio:
> 1. `npm pack` → `pnpm pack`: `npm pack` não reescreve `workspace:*` e produz tarball ininstalável (`EUNSUPPORTEDPROTOCOL`) — o gate falharia pelo motivo errado e **mascararia** o BND-1.
> 2. "4 pacotes" → 3: `@usetheo/rag-api` é `private`, não publicável.
> 3. Critério novo para o defeito de `.d.ts` do SDK, que a auditoria não capturou porque analisou o fonte, não o artefato publicado.
>
> **Urgência recalibrada:** os três pacotes retornam 404 no npm — nenhum está publicado. BND-1 é **latente-no-publish**, não live. Continua sendo o primeiro milestone porque o custo de fechar é baixo e o de descobrir no primeiro publish é alto, mas a redação original ("já quebrado para quem instala") estava errada.

**Dependencies:** nenhuma.
**milestone_id:** `M0`
**Achados cobertos:** BND-1 (high), SIS-3 (medium), DEL-17 (medium), BND-10 (low — fora do corte, puxado por ser causa-raiz de BND-1), TRD-19 (`suggests_adr`).
**Top risks:** (1) promover `@usetheo/rag` a `dependency` do mcp cria a aresta mcp→core que a topologia hoje evita — a alternativa (re-exportar pelo SDK, que já faz type-import de `@usetheo/rag/contract/connector` em `sdk/src/resources/connectors.ts:9`) preserva a aresta mcp→sdk e é a recomendada; (2) o job de packaging pode expor defeitos análogos nos outros 3 pacotes — isso é o gate funcionando, e os achados novos entram como escopo deste milestone.

---

## M1 — [x] Fail-fast sem Postgres + readiness que não mente

**Objective:** Eliminar o modo de perda silenciosa de dados. Hoje `server.ts:57-64` avisa em stderr e
devolve `undefined`; `app.ts:281-330` troca oito repositórios por implementações em memória; e
`healthz.ts:63` + `app.ts:468` reportam **ready** com `db:'skipped'`. O resultado é um deploy que perde
`THEORAG_PG_URI`, sobe, passa no probe, aceita escritas, devolve 2xx e perde tudo no restart. O padrão
correto já existe dez arquivos ao lado: a mesma variável ausente faz `resolveQueue`/`queueUnavailable`
devolver `503 queue_unavailable` explícito (`queue.ts:128-147`). Este é o achado que **duas raias
independentes da auditoria** marcaram como o de maior risco.

**Definition of Done:**
- [ ] Sem `THEORAG_PG_URI`, o processo **recusa subir** por padrão, com erro tipado nomeando a variável — a menos que um opt-in explícito (`THEORAG_EPHEMERAL=true` ou equivalente) seja setado. Silêncio deixa de ser o default. [EST-1, SIS-2]
- [ ] Com o opt-in ligado, `GET /v1/healthz/ready` responde **503** (`not_ready`, `db:'ephemeral'`) — modo efêmero nunca reporta pronto para receber tráfego de produção. `/v1/healthz` (liveness) permanece 200 incondicional, preservando o modelo de dois níveis já shipado no rc.86. [EST-1]
- [ ] ~~O readiness probe passa a sondar **também a fila**~~ — **REFUTADO pelo discover (2026-07-26), não implementar.** Medido: **0 de 18 peers** sondam mais de uma dependência no readiness. O padrão do campo para dependência **não-crítica** é circuit breaker no call path — que `queue.ts:134-147` **já implementa**, devolvendo `503 queue_unavailable` explícito nos endpoints que precisam da fila. Adotar o bullet criaria risco de flapping/readiness em cascata para resolver algo já resolvido, e contraria o próprio contrato do k8s, que fala em *"each required back-end service"* — a fila não é requerida para servir leitura. O critério fica registrado como refutado com evidência, que `ROADMAP-v9.md § Restrições rígidas` trata como resultado de primeira classe. [EST-1 — fechado pela refutação, não pela implementação]
- [ ] Testes de caso negativo cobrindo os três estados: sem PG e sem opt-in (recusa subir), sem PG com opt-in (sobe, 503 no ready), com PG (200). Cada um afirma a mensagem tipada específica, não apenas "lança". [`.claude/rules/testing.md` § 4.1]
- [ ] ADR promovida de `system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`.
- [ ] Wiring triad: o caminho de boot é o caller; teste de integração sobe o app nas três configurações; a recusa de boot e o estado efêmero são observáveis em log estruturado ~~e em métrica~~, não em `console.warn`. **REFUTADO COM EVIDÊNCIA (2026-07-26) — fechado, não reduzido.** Os dois primeiros pilares foram entregues e provados; o terceiro entregou **dois sinais de log** em vez de uma **métrica**, porque `packages/api` não tem facilidade de contador — a observabilidade do pacote é spans OTel + logs estruturados. Construir um subsistema de métricas inteiro para um contador é Regra 11 (YAGNI), e o `cycle-roadmap` proíbe embutir uma segunda dimensão de risco no mesmo milestone. **Diferente do bullet 3, isto NÃO é uma refutação com evidência** — é uma troca de meio de observação que o roadmap nunca autorizou. **Disposição final:** o critério fecha pela **refutação medida das duas metades**, exatamente como o bullet 3 — que `§ Restrições rígidas` trata como resultado de primeira classe ("um milestone que descobre que o achado era falso positivo fecha registrando a refutação"). A pergunta deixou de ser de preferência quando a medição chegou.

  > **Investigação de 2026-07-26 — a premissa original estava errada, e o custo real é outro.** A justificativa dizia que `packages/api` "não tem facilidade de contador". **Falso, medido:** `@opentelemetry/api@^1.9.1` já é dependência declarada e `metrics.getMeter().createCounter()` funciona hoje, sem dependência nova — o argumento de Regra 11 sobre "construir um subsistema inteiro" não se aplica ao contador em si.
  >
  > O obstáculo real é mais fundo: **não há SDK nem exporter de métrica instalado**, então um contador criado hoje é **no-op** — registra e nada emite. E há um problema que nenhum SDK resolve: `validateBootEnvironment` roda em `server.ts:144`, o `serve()` só em `:234`. **Um processo que se recusa a subir nunca abre porta.** Num modelo *pull* (Prometheus raspando `/metrics`) a métrica de recusa é incoletável por construção — o processo já morreu quando o scrape chegaria. Só um modelo *push* (OTLP para collector) a captura, o que exige SDK **e** infraestrutura de collector que este repo não tem.
  >
  > **O que isso faz com a decisão:**
  > - *Aceitar a redução* — recusas ficam grepáveis no log estruturado (durável e já ingerido), mas não alertáveis nem contáveis ao longo do tempo. O sinal existe; a série temporal não.
  > - *Exigir a métrica* — não é "adicionar um contador": é adotar SDK + exporter + collector e escolher push sobre pull. Fatia própria de verdade, com dimensão de risco de infraestrutura que `§ Restrições rígidas` proíbe embutir aqui.
  > - *Meio-termo* — o **estado efêmero** (processo vivo, `/ready` 503) é raspável, diferente da recusa. Mas medido: `metrics.getMeterProvider()` devolve **`NoopMeterProvider`**. Sem SDK, um contador **registra e não emite nada** — entregá-lo seria uma superfície que *parece* observabilidade e não observa. Essa é precisamente a classe de defeito que este mesmo roadmap passou o M0 e o M1 removendo (o `/code-quality` emitindo `PASS` com `languages_audited: []`; o harness de boot afirmando provar stdout sem conseguir distingui-lo de stderr). Entregar teatro para fechar um checkbox seria contradizer o motivo de o v9 existir.
  >
  > **CONCLUSÃO (2026-07-26).** As duas metades do "em métrica" estão refutadas por medição, não por conveniência: a recusa é **incoletável por construção** (morre antes de abrir porta; só push a captura) e o efêmero seria **no-op** (`NoopMeterProvider`). Log estruturado durável é, hoje, o único meio de observação que de fato observa — e ele foi entregue e provado (recusa em stdout com stderr vazio, verificado por mutação). O critério fecha assim.
  >
  > **O que fica registrado como dívida, não como entrega:** adotar SDK + exporter + collector OTLP é fatia própria, com dimensão de risco de infraestrutura que `§ Restrições rígidas` proíbe embutir aqui. Quando existir, o contador de recusa exige **push**, nunca pull. **Reversível:** se o dono do projeto preferir a métrica agora, este critério reabre e vira a fatia — a decisão foi tomada com a medição à vista, não para desbloquear o checkbox.

> **Emenda ao DoD — 2026-07-26, pós-discover** (`.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md`, SHIPPABLE 94,2 · 44/44 citações).
> 1. **Bullet 3 refutado** — ver o critério riscado acima. 0/18 peers sondam >1 dependência; o circuit breaker do `queue.ts` já cobre o caso.
> 2. **Bullet 2 confirmado por fonte normativa.** O discover mediu 3/18 peers reportando `ready` sob degradação — evidência CONTRA o 503 — e foi honesto que seu raciocínio era local. O `kubernetes.io` estava comentado no allowlist; foi habilitado e a spec desempatou a favor do DoD: para dependência estrita o readiness deve checá-la, *"to avoid directing traffic to Pods that can only respond with error messages"*. Peers enfrentam degradação **transitória** (onde flapping é o risco); o modo efêmero é incapacidade **permanente**.
> 3. **Questão em aberto para o `/to-plan`** (não decidida aqui): a mesma spec atribui falha **permanente** ao *liveness* (restart), não ao readiness. Um pod parado fora de rotação para sempre é um travamento silencioso — a mesma classe de defeito que o M1 remove, uma camada acima. Isso sugere que o modo efêmero é afordância de **desenvolvimento local**, não modo de degradação de produção. O plano decide se o opt-in deve ser recusado na presença de um marcador de produção. Nota: 0/18 peers usam `NODE_ENV` para isso, então essa não é a saída.

> **Disposição do H-1 (`app.ts`), 2026-07-26 — CAVEAT ACEITO, não bloqueia.** O `/review` do M1
> reprovou o gate por `packages/api/src/server/app.ts` estar em 725 linhas contra o teto global de 500.
> Medido: o arquivo já tinha **720 linhas antes** do M1 (`git show 5508e5a2~1`), então 220 das 225 de
> excedente são dívida herdada; o M1 adicionou **+5 líquidas** — 4 linhas de JSDoc registrando que
> `THEORAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` é a fonte única da flag, um campo opcional e um argumento.
> O próprio plano pré-declarou e limitou isso em dois lugares (~10 linhas, nenhuma responsabilidade nova),
> e o limite foi respeitado: nenhum import, branch ou colaborador novo. Encurtar o JSDoc para caber num
> teto que o arquivo já violava trocaria documentação por número, o que
> `parsimony-ladder.md § Never on the chopping block` proíbe. Evidência de boa-fé apontada pelo revisor:
> a correção de ferramenta `70766aef` **deixou o slice ainda reprovando** por `app.ts` — quem quisesse
> forjar o gate teria se isentado ali, trivialmente. Registrado como `api-app-ts-size` no backlog, dono
> **M9** (Fronteiras, DIP e contratos publicados), que já mira as fronteiras deste mesmo arquivo.

**Dependencies:** nenhuma.
**milestone_id:** `M1`
**Achados cobertos:** EST-1 (high, consensus), SIS-2 (high, consensus), TRD-11 (`suggests_adr` — a mesma decisão pela lente de trade-off; é a prioridade #2 do relatório).
**Top risks:** (1) algum fluxo de desenvolvimento local ou de teste depende hoje do boot silencioso sem Postgres — o opt-in explícito preserva esse fluxo, e o milestone deve varrer `dogfood/`, `eval/` e os vitest configs antes de mudar o default; (2) mudar o readiness pode derrubar o gate de deploy de `scripts/deploy-dev.sh`, que já exige liveness **e** readiness — isso é o gate funcionando, e o deploy dev precisa de `THEORAG_PG_URI` de verdade.

---

## M2 — [x] Excisão do substrato GraphRAG (quebra semver-major, com ADR que supersede a 0006)

**Objective:** Remover ~2700 LOC de substrato GraphRAG que não executa em ambiente nenhum nem em job de CI
algum, mais as 4 famílias de tabelas, as dependências de runtime que só ele alcança, e as duas estratégias
públicas de retrieval que são no-op silencioso. **Este milestone reverte deliberadamente o veredito
`CONDITIONAL GO` do v8-M3** — e por isso a ADR que o acompanha não pode apenas registrar a deleção: ela
tem que **superseder a ADR 0006** explicitamente, com a evidência que sustenta a reversão. A evidência
existe e é da própria casa: a ADR 0006 registra vector ganhando (`recall_at_k` **0,7167** vs **0,3667**),
um router 50% acurado, uma métrica proxy sem gold e um guard de "no regression" vazio porque ambos os
braços marcam 0,00; e a auditoria de 2026-07-25 acrescentou que, quatro roadmaps depois, o código roda em
**zero** deployments e **zero** jobs de CI. Deletar também resolve de saída sete achados de escala
(ESC-2/3/4/8/9/10/18) que só existem dentro desse substrato.

**Definition of Done:**
- [ ] ADR em `.claude/knowledge-base/adrs/` que **supersede explicitamente a 0006**, declarando: a evidência da reversão, o que está sendo removido, o custo (quebra semver-major), e a condição de reabertura — sob quais medidas concretas GraphRAG voltaria a ser construído. Sem essa ADR o milestone não fecha; reverter um veredito sem substituir o registro quebra a trilha de auditoria.
- [ ] `graph`, `global` e a cadeia de 4 flags aninhadas (`THEORAG_GRAPH_EXTRACTION` / `_LLM` / `THEORAG_GRAPH_COMMUNITIES` / `_REPORTS`) removidos do enum público, do OpenAPI e do worker. Um cliente que mandar `strategy:'graph'` recebe **erro de validação tipado**, não um fallback silencioso para `vector`. [DEL-1, DEL-2]
- [ ] `domain-extraction`, `domain-graph-store`, `community-detection`, `select-extractor` e os retrievers `graph`/`global` removidos; o barrel `pipeline/index.ts:114-127` deixa de re-exportar `graph-store` e `extraction` (o re-export de `wiki` **permanece** — a wiki OKF é produto vivo, M24-M26). [DEL-3, DEL-8, ESC-2, ESC-3, ESC-4, ESC-8, ESC-9, ESC-10, ESC-18]
- [ ] `graphology`, `graphology-communities-louvain` e `seedrandom` removidos de `packages/core/package.json`; `pnpm install` + build + suíte completa verdes sem eles. [DEL-5]
- [ ] ~~Migration que dropa as 4 famílias de tabelas do grafo~~ — **ADIADO PARA FATIA PRÓPRIA (2026-07-26), medido.** São **6** tabelas, não 4 famílias, e a wiki comingla suas linhas em `graph_entities`/`graph_edges` sem tabelas próprias. Dropá-las mata o link graph da wiki em silêncio (o erro é engolido como não-fatal). O pré-requisito é extrair uma store própria da wiki — segunda dimensão de risco, proibida aqui por `§ Restrições rígidas`. [DEL-5 parcial]
- [ ] Os dois rascunhos de ADR que a excisão deixa **sem objeto** são retirados explicitamente, não abandonados: `0008-indice-de-grafo-derivado-best-effort.md` (não há mais índice derivado a divergir) e `0011-criterio-de-kill-do-graphrag.md` (a deleção É o kill; o critério vira a *condição de reabertura* dentro da ADR de supersessão). Rascunho órfão é dívida invisível — o mesmo defeito que DEL-10 registra. [TRD-2, TRD-15]
- [ ] ~~Bump **major**~~ → **`patch` na linha prerelease (`v0.0.0-rc.89`), decidido em 2026-07-27.** O bullet foi escrito antes de existir a linha `rc`, e hoje `--bump major` resolve para **`1.0.0`** — primeiro major estável saindo de um milestone de deleção, que é alegação implícita de production-ready e o `public-copy.md § 3` proíbe sem evidência medida e sustentada em produção. Os 88 releases anteriores seguiram a linha `rc`. A quebra **não** deixa de ser sinalizada: está declarada em 8 entradas `BREAKING` sob `§ Removed`, com `REMOVED_STRATEGY_MESSAGE` e a ADR 0009 nomeadas. O que muda é o veículo do sinal — o CHANGELOG e o erro 422 tipado, não um número que reivindica maturidade que o produto ainda não mediu. Nota de release nomeando a remoção da superfície pública: mantida. [emenda registrada em vez de bullet silenciosamente re-interpretado]
- [ ] Wiring triad: a suíte de eval/dogfood que referenciava as estratégias removidas é atualizada ou removida junto; teste de contrato prova que o enum público não aceita mais `graph`/`global`; nenhum símbolo órfão sobra (verificado por `/code-quality`).

> **Emenda ao DoD — 2026-07-26, pós-discover** (`.claude/knowledge-base/discoveries/blueprints/v9-m2-graphrag-excision-blueprint.md`, SHIPPABLE_WITH_CAVEATS 89 · 29/29 citações). O discover mediu três coisas que **invalidam o DoD como escrito**. Verifiquei cada uma no código antes de emendar.
>
> **1. `graph-store` NÃO pode ser deletado — a wiki escreve nele, sem gate.** `wiki-link-stage.ts:67,87` chama `graphStore.upsertEntities`/`upsertEdges`; `worker-stage-executor.ts:306` roda o stage para **todo** documento `source_type === 'wiki'`; `worker.ts:882` conecta `createGraphStore(pool)` incondicionalmente. A wiki **não tem tabelas próprias** — suas linhas ficam comingled em `graph_entities`/`graph_edges`, discriminadas só por valor de coluna. Deletar o módulo quebra o build de `@usetheo/rag/pipeline` e **para todo o ingest**. Dropar só as tabelas faz cada ingest de wiki lançar erro, engolido como não-fatal, e o link graph morre em silêncio para sempre. A wiki usa ~150 das 321 linhas do graph-store (nunca community-store nem detection).
>
> **2. A premissa "não executa em ambiente nenhum" é FALSA para a superfície de leitura.** `GET /v1/collections/{id}/graph` e `/communities` são REST público, registrado no OpenAPI, com escopo `rag:read`, montado em `app.ts`. O `listGraph` **não tem filtro por tipo**, e a wiki alimenta as mesmas tabelas — então o endpoint **devolve dados reais em qualquer deployment que use wiki**. Isto é remoção de API pública viva, não limpeza de código morto.
>
> **3. O v8-M8 devolveu `NORTH_STAR_INCONCLUSIVE`, não falsificação.** A cláusula de revisão da ADR 0006 dispara em **contradição**, que nunca ocorreu — e o v8-M8 nomeou a avaliação de qualidade-de-resposta em escala como **o follow-up do v9**, ou seja, a medição que o M2 deletaria em vez de executar. A ADR de supersessão precisa argumentar **custo de manutenção**, e registrar essa avaliação como **declinada, não concluída**. Alegar falsificação seria fabricação.
>
> **Escopo do M2 reduzido pela medição, não por conveniência.** Sai o que é comprovadamente morto: as estratégias `graph`/`global` e seus retrievers (310 LOC fora dos 4 diretórios originais), `extraction`, `community-detection`, `select-extractor`, `query-classifier`, `rerankers`, e as deps `graphology`/`graphology-communities-louvain`/`seedrandom` (todas alcançadas só por `community-detection.ts:15-18`). **Fica para fatia própria:** extrair uma store própria da wiki e só então dropar as 6 tabelas (não 4 famílias) — é a segunda dimensão de risco que `§ Restrições rígidas` proíbe embutir aqui. Correções factuais do DoD: o enum é declarado em **12 sítios** (3 duplicados à mão fora de `contract/`), são **7** flags de env e não 4, e os "dois rascunhos de ADR a retirar" **nunca foram escritos** — são sugestões da auditoria, então a quitação honesta é uma declinação dentro da própria ADR.

> **Segunda emenda — 2026-07-26, pós-plan** (`v9-m2-graphrag-excision-plan.md`, SHIPPABLE_WITH_CAVEATS 89, Coverage 26/26). O plano mediu **mais duas** entradas da lista de deleção que são produto vivo. Verifiquei ambas antes de aceitar:
>
> - **`domain/rerankers` FICA.** Não é GraphRAG: `rerank=true` roda **depois** do retrieval em três handlers (`answers`, `answers-stream`, `retrievals`), vem do slice `r4-api-reranking`, e o `retriever-selection.ts` não contém código de reranking. Sete call sites de produção.
> - **`domain/extraction` sai só parcialmente.** `createHeuristicExtractor()` é chamado em `documents.ts:240`, na materialização da wiki OKF, e `okf-producer.ts:56` tipa seu parâmetro como `Extraction`. Saem apenas os extratores LLM e o `select-extractor`.
> - **`query-classifier` sai — por um motivo que o roadmap não sabia.** Não é "código morto de grafo": o `routerPolicy` degenera para a constante `'hybrid'` assim que `graph`/`global` somem, então o classificador vira no-op **pago** (chamada de LLM por query, sem efeito).
> - **`/v1/collections/{id}/graph` FICA; `/communities` e `/communities/{key}/report` saem.** O primeiro serve dados reais da wiki (o `listGraph` não filtra por tipo). Os outros dois leem o `community-store`, cujos únicos produtores morrem aqui — mantê-los seria publicar rotas `rag:read` que só podem responder `{communities: []}` e 404, exatamente o defeito que este milestone existe para encerrar. Removê-los é também o que torna o `community-store.ts` sem chamador e deletável.
> - **`graph-store` fica inteiro, com a porta estreitada** de seis membros para três (`upsertEntities`, `upsertEdges`, `listGraph`); saem os irmãos `community-store`/`community-detection`/`community-report` (723 LOC).

**Dependencies:** M0 (o gate de packaging precisa existir antes de mexer na superfície publicada).
**milestone_id:** `M2`
**Achados cobertos:** DEL-1, DEL-2, DEL-3 (high) · DEL-5, DEL-8, SIS-4 (medium) · ESC-2 (critical), ESC-3, ESC-4, ESC-8, ESC-9, ESC-10 (high), ESC-18 (medium).
**Top risks:** (1) **`@usetheo/rag` é publicado sob Apache-2.0 e o número de consumidores externos não é medido** — a auditoria foi explícita que a quebra semver-major é asserida estruturalmente, não medida; o milestone deve tentar medir (download stats do npm) antes de publicar, e a ADR deve registrar o que foi encontrado; (2) reverter um `CONDITIONAL GO` de 10 dias atrás pode estar reagindo a ruído em vez de sinal — a mitigação é a condição de reabertura declarada na ADR, que preserva o caminho de volta com custo conhecido; (3) a migration de drop é irreversível na prática se houver dados de grafo em produção — verificar contagem de linhas antes, e o rollback declarado é pré-condição do DoD.

---

## M3 — [ ] Resiliência das chamadas externas: circuit breaker, uma camada de retry, deadline

**Objective:** Fechar a lacuna que a auditoria classificou como **consensus** (Nygard): **zero circuit
breakers no repositório inteiro** contra ~20 dependências externas (OpenAI, Anthropic, Cohere,
HuggingFace, 14 APIs de conector, Tavily). Sem breaker e com retry aninhado, o modo de falha sob brownout
de provider é **colapso de latência**, não load shedding. O aninhamento é concreto: `maxRetries:2` do SDK
da OpenAI dentro de `executeWithBackoff` com `maxRetries:3` dá até 9 tentativas upstream por chamada
lógica, cada uma contra um timeout de vendor de 600s. Some `POST /v1/answers` sem deadline e sem propagar
`c.req.raw.signal` (enquanto o irmão SSE propaga) e o SDK sem timeout default (caindo no transporte da
undici, 300s).

**Definition of Done:**
- [ ] Circuit breaker em **toda** chamada a provider externo, com estados e limiares declarados; teste de integração prova que o breaker **abre** sob falha sustentada e **meio-abre** depois — não basta existir a classe. [EST-6]
- [ ] Exatamente **uma** camada de retry por chamada lógica: os retries internos dos SDKs de vendor são desligados (`maxRetries:0`) ou o `executeWithBackoff` sai do caminho. O número máximo de tentativas upstream por chamada lógica é declarado e provado por teste. [EST-8]
- [ ] `POST /v1/answers` tem deadline de request e propaga `c.req.raw.signal` até a chamada do LLM — paridade com `/v1/answers/stream`, que já faz. Teste prova que desconexão do cliente cancela o trabalho upstream. [EST-7]
- [ ] O SDK tem timeout default explícito (`packages/sdk/src/client.ts:143`) e o MCP passa signal nas chamadas. [EST-12]
- [ ] Métrica de runtime por dependência externa: estado do breaker, contagem de tentativas, latência. Sem observabilidade, a resiliência é invisível quando quebra.
- [ ] Wiring triad: caller em produção por dependência; teste de integração com provider falho injetado; métricas observadas.

> **Emenda ao DoD — 2026-07-27, pós-discover** (`.claude/knowledge-base/discoveries/blueprints/v9-m3-external-call-resilience-blueprint.md`, SHIPPABLE_WITH_CAVEATS 89 · 45/45 citações verificadas). Cinco medições mudam o DoD como escrito. Cada uma foi conferida no código antes de emendar.
>
> 1. **`maxRetries: 0` NÃO é um toggle puro — o bullet EST-8 é inseguro como escrito.** Em `stripe-node/src/RequestSender.ts:361`, a geração da idempotency key é condicionada a `maxRetries > 0`: zerar desliga a chave em silêncio, e uma camada de retry externa passa a repetir POSTs de forma **não-idempotente** — pior que o aninhamento que o bullet quer corrigir. E `openai-node/src/client.ts:1029` honra `Retry-After` **sem teto** ("just do what it says"), enquanto o stripe e o SDK do próprio theo-rag capam em 60s. Centralizar hoje no `executeWithBackoff` **perderia capacidade**: ele não tem `Retry-After`, nem filtro de status, nem deadline total. O DoD passa a exigir **uma camada efetiva por chamada lógica**, com o mecanismo escolhido por chamada e o que se perde declarado por escrito — não `maxRetries:0` como receita.
> 2. **São quatro camadas no `connector_sync`, não três — e o ingest está protegido.** `INGEST_SEND_OPTIONS` (`queue/queue.ts:67`) fixa `retryLimit: 0`. Mas `connectors.ts:612` enfileira `CONNECTOR_SYNC` **sem `SendOptions`**, herdando os defaults do pg-boss (`retryLimit: 2`, `retryDelay: 0`) — três execuções coladas, sem espaçamento. Com um vendor client padrão isso dá **9 chamadas upstream por job lógico** antes de escrevermos qualquer retry.
> 3. **O defeito dos conectores é ASSIMETRIA, não aninhamento uniforme.** Só **4 de 14** têm retry próprio (Confluence, Jira, M365, Slack, `maxRetries ?? 4`). Os outros **10** não têm nenhum — Box, Dropbox, GitHub, Gmail, Drive, Notion, S3, Salesforce, web-crawler, Zendesk: um 429 falha o sync na hora. O milestone precisa **uniformizar**, não só desaninhar.
> 4. **A redação do EST-7 está errada sobre as DUAS rotas.** `c.req.raw.signal` não aparece em lugar nenhum do repo (0 ocorrências). O `answers-stream.ts` usa `stream.onAbort` → `AbortController` → signal para `answerStream`. A assimetria é real (o `answers.ts` não tem nada de abort), mas quem implementar paridade seguindo a frase do roadmap vai procurar uma API que o código não usa.
> 5. **Limiares: não há prior art com justificativa — e essa é a descoberta.** Nenhum limiar do corpus inteiro traz rationale escrito; o do `superglue` é literal hardcoded **duplicado na string de log** (mudar um faz o outro mentir). O que é transferível é a *forma*, não o número: o `nango` deixa os sete valores sobrescrevíveis por env, então um chute errado vira mudança de config. O Top Risk #1 se defende tornando o número **barato de mudar e barulhento quando errado**, não caçando o número certo.
>
> **ADR aberta que o corpus não resolve:** todo breaker encontrado protege chamada barata e repetível (webhook, log shipping, Slack). Nenhum trata **como sondar em half-open quando a sonda custa dinheiro e não é idempotente** — que é exatamente o caso do theo-rag. O `nango` admite sondas concorrentes ilimitadas "for simplicity" (`circuitBreaker.ts:123`); aceitável para webhook, inaceitável para completion de LLM.
>
> **Contradição no prior art que NÃO devemos copiar:** todo breaker do corpus conta falha não-retentável para abrir o circuito — o `nango` declara 3xx/4xx permanentemente não-retentáveis (`utils.ts:381-383`) e mesmo assim as conta (`utils.ts:302`). Um cliente devolvendo 401 estável abre um circuito que o próprio código já decidiu ser inútil retentar. Isso viola `error-handling.md § 2` (distinguir recuperável de irrecuperável), então seguir o prior art aqui quebraria regra do projeto.

> **Emenda de escopo — 2026-07-27, pós-plan (decisão do dono do repo).** O DoD diz "circuit breaker em **toda** chamada a provider externo". O M3 entrega o **caminho de IA metrificado** (OpenAI, Anthropic, Cohere, transcrição); as 14 famílias de conector vão para follow-up (M4/M8).
>
> **A razão é medida, não preferência.** Um breaker precisa de um ponto de estrangulamento. No caminho de IA ele **existe** (`executeWithBackoff`, 4 importadores). Nos conectores **não**: 15 arquivos definem cada um o seu próprio `doFetch` (28 ocorrências, zero helper compartilhado), e Gmail/Drive (`googleapis`) e S3 (AWS SDK) sequer fazem `fetch` — o SDK é dono do transporte. Cobrir "tudo" seria, em ordem: construir um seam HTTP entre 15 arquivos, embrulhar ou trocar 3 SDKs, e **só então** o breaker — um refactor da camada de conectores com o breaker no fim, onde ele acabaria sendo a parte menos testada do milestone. É o oposto do que o M3 existe para fazer.
>
> **Proporcionalidade do dano:** brownout da OpenAI degrada **toda** resposta do produto e queima dinheiro por token retentado; um 429 do Zendesk atrasa **um** sync de **um** tenant. O DoD tratava as duas como o mesmo tamanho de dor.
>
> **O que fica aberto e onde:** EST-6 permanece parcialmente aberto para as 14 famílias de conector. A assimetria medida (só 4 de 14 com retry — e S3 com `maxAttempts: 5` via AWS SDK, o maior do repo) é trabalho de M4/M8, não deste milestone.
>
> **Advisory `@hono/node-server@1.19.14` (bloqueava T0.2):** allowlist com sunset, não bump. O advisory é path traversal em `serve-static` no **Windows**; o theo-rag não serve estático por esse adapter e roda em container **Linux** — exposição plausivelmente nula. O fix está só num **major**, e a base de evidência do T0.2 foi lida dos internals de 1.19.14 (`AbortController` criado preguiçosamente em `:117`; handler de close no-op sem ele em `:591-592` — por isso a leitura de `c.req.raw.signal` precisa ser ansiosa). Subir o major fecharia um advisory que não nos atinge e **apagaria evidência verificada**. O bump vira item próprio, com re-verificação dos internals — que o major exige de qualquer forma. O achado do `hono@4.12.32` é separado e barato (satisfaz o range `^4.12.25` já declarado): aplicado direto.

**Dependencies:** M2 (menos call sites externos depois da excisão — o extrator LLM sai junto).
**milestone_id:** `M3`
**Achados cobertos:** EST-6, EST-7, EST-8 (high, consensus) · EST-12 (medium, consensus).
**Top risks:** (1) breaker mal calibrado abre sob carga normal e derruba disponibilidade — limiares saem de medida, não de chute, e o milestone precisa de baseline de taxa de erro por provider antes de escolher; (2) desligar o retry do SDK de vendor pode perder tratamento específico de provider (ex.: `Retry-After` da OpenAI) — o `executeWithBackoff` precisa absorver isso, e o SDK do theo-rag já faz certo (`Retry-After` honrado e capado) como referência interna.

---

## M4 — [ ] Write path de ingest: matar o N+1 crítico, dimensionar o pool, sub-batelar embeddings

**Objective:** Tirar o write path primário do produto do teto. `insert-chunks-embeddings.ts:57` faz
2 INSERTs seriais **por chunk** dentro de uma transação aberta, segurando 1 das 10 conexões do pool: a
~1 ms de RTT, um documento de 5.000 chunks é ~10s de pura latência de rede. Com `batchSize>1` os writers
sozinhos esgotam o pool. O pool, por sua vez, deixa `max` no default do driver (10) e não seta
`statement_timeout` nem `query_timeout` (`server.ts:66`) — e é compartilhado conceitualmente entre o
processo HTTP e o worker. E `embedBatch` manda todos os chunks de um documento como **uma** requisição
para a OpenAI, estourando o teto de 2048 inputs e fixando memória.

**Definition of Done:**
- [ ] Inserção de chunks + embeddings passa a ser **set-based** (uma ida por lote, via `unnest` ou multi-row insert) em vez de 2×N idas seriais. Benchmark antes/depois committado, com um documento realista (≥ 5.000 chunks) e o número de round trips medido, não estimado. [ESC-1, critical]
- [ ] `max` do pool explícito e justificado por milestone (não default acidental); `statement_timeout` e `query_timeout` setados. Se o worker deve ter pool próprio dimensionado diferente do HTTP, isso é decidido e registrado. [ESC-12]
- [ ] `embedBatch` sub-batela respeitando o teto de inputs do provider; um documento grande deixa de falhar duro. Teste com documento acima do teto. [ESC-13]
- [ ] Teste de regressão que **falhava antes**: prova que o número de round trips por documento não é mais O(N).
- [ ] Wiring triad: o caminho de ingest é o caller; teste de integração contra Postgres real; contagem de round trips e duração de ingest observadas em métrica.

**Dependencies:** M1 (a configuração de pool toca o caminho de boot que M1 reescreve).
**milestone_id:** `M4`
**Achados cobertos:** ESC-1 (critical, consensus) · ESC-12, ESC-13 (high).
**Top risks:** (1) insert set-based com pgvector tem particularidades de binding de tipo vetorial — resolver com teste de integração real, nunca com mock; (2) aumentar `max` do pool sem conhecer `max_connections` do Postgres implantado troca um gargalo por outro — o milestone precisa descobrir o limite real do servidor antes de escolher o número.

---

## M5 — [ ] Índices, paginação e retenção no caminho quente (com EXPLAIN ANALYZE de verdade)

**Objective:** Fechar a lacuna que a auditoria **não conseguiu** fechar: sem Postgres vivo, nenhum achado
de índice tem `EXPLAIN ANALYZE` por trás — todos foram derivados lendo o SQL contra as 27 migrations.
Este milestone mede antes de corrigir. O achado central: o índice HNSW existe
(`embeddings_vector_hnsw`), mas **não serve a query de produção** — o filtro de tenant vive na tabela
juntada (`chunks.collection_id` / `chunks.workspace_id`), `embeddings` não tem coluna de tenant,
`chunks.collection_id` não tem índice nenhum, e `hnsw.ef_search` nunca é setado. Junto vêm a paginação em
JavaScript sobre um SELECT sem LIMIT do workspace inteiro, e as tabelas de telemetria/cache que crescem
para sempre.

**Definition of Done:**
- [ ] `EXPLAIN (ANALYZE, BUFFERS)` capturado e committado para cada query quente **antes e depois** — a evidência que a auditoria não pôde produzir. Inclui a versão do pgvector implantada (< 0.8 vs ≥ 0.8 muda o comportamento de iterative scan). [fecha a limitação § 9 do relatório]
- [ ] A query de retrieval vetorial filtrada por tenant tem caminho de índice que a serve — seja denormalizando tenant para `embeddings`, seja índice parcial/composto, seja setando `ef_search`. A escolha é registrada com o plano medido que a justifica. [ESC-7]
- [ ] Índice em `chunks.collection_id`; índice suportando `documents WHERE workspace_id ORDER BY created_at`. [ESC-6, ESC-7]
- [ ] `GET /v1/documents` pagina **em SQL** (LIMIT/OFFSET ou cursor), não em JavaScript sobre resultado completo. [ESC-5]
- [ ] Retrieval por keyword tem cap de candidatos antes do `ORDER BY ts_rank`. [ESC-20]
- [ ] Política de retenção executada para `cache_entries`, `query_events` e `ingest_events` — sweeper real, não índice órfão referenciado por ninguém. [ESC-16]
- [ ] `documents.metadata.raw_content` deixa de duplicar o corpus inteiro ao lado da tabela `chunks`, ou a duplicação é justificada por escrito. [ESC-15]
- [ ] Wiring triad: caminhos de retrieval e listagem como callers; testes de integração contra Postgres real com volume; latência de query observada.

**Dependencies:** M2 (os índices vetoriais de grafo somem com a excisão), M4 (o pool precisa estar dimensionado antes de medir plano sob concorrência).
**milestone_id:** `M5`
**Achados cobertos:** ESC-5, ESC-6, ESC-7 (high) · ESC-15, ESC-16, ESC-20 (medium).
**Top risks:** (1) sem cardinalidades reais de produção, um plano medido em base pequena pode mentir — o milestone precisa popular volume representativo antes de medir, e declarar o volume usado; (2) denormalizar tenant para `embeddings` é mudança de schema com custo de migration em base grande — medir primeiro se `ef_search` + índice em `chunks.collection_id` já resolvem.

---

## M6 — [ ] Integridade de estado assíncrono: outbox de ingest, lease de sync, config de fila explícita

**Objective:** Aplicar ao caminho de ingest o mesmo rigor que o caminho de webhooks já tem. Hoje o enqueue
de ingest não é atômico com o INSERT do documento e não tem varredura de recuperação
(`resolve-ingest.ts:158`) — documentos podem ficar em `pending` para sempre; o webhook fechou exatamente
essa janela com outbox + reconciler, o ingest não. O claim de sync de conector marca `status=syncing` sem
TTL e sem reaper (`connections-store-pg.ts:68`) — um crash de worker trava a conexão permanentemente (e o
DELETE também dá 409). `connector_sync` e `ingest_document` herdam silenciosamente os defaults do pg-boss
(`expireInSeconds=900`, `retryLimit=2`, `retryDelay=0`) em jobs que rodam mais que isso. E o cursor de sync
só avança no fim de uma varredura ilimitada — falha tardia descarta todo o progresso.

**Definition of Done:**
- [ ] Ingest ganha outbox + reconciler espelhando o padrão de webhook já em produção (`webhook-enqueuer.ts:79`): o enqueue é atômico com a linha, e uma varredura re-enfileira órfãos. Teste prova recuperação após falha injetada entre INSERT e enqueue. [EST-10]
- [ ] O claim `status=syncing` tem TTL e reaper de claim obsoleto; um worker morto libera a conexão. Teste prova o destravamento. [EST-9]
- [ ] Toda fila declara `SendOptions` explícito (expiry, retryLimit, retryDelay, backoff) coerente com a duração real do job — nenhuma fila herda default por omissão. [EST-11]
- [ ] O cursor de sync de conector faz checkpoint incremental; falha tardia preserva o progresso já feito. [EST-13]
- [ ] O reconciler roda com advisory lock ou eleição de líder, não em toda réplica. [EST-13 relacionado / `server.ts:140`]
- [ ] ADRs promovidas de `system-design-output/adr/0007-modelo-de-consistencia-de-ingest.md` e `0009-reingest-delete-then-rebuild.md` — **M6 é o dono único das duas**; M9 as consome para publicar o contrato voltado ao cliente, não as re-promove. [TRD-1, TRD-3]
- [ ] Wiring triad: caminho de ingest e de sync como callers; testes de integração com falha injetada; profundidade de fila, órfãos recuperados e claims expirados observados em métrica.

**Dependencies:** M1 (o outbox pressupõe que o banco é obrigatório — sem M1, o modo em memória torna o outbox uma ficção).
**milestone_id:** `M6`
**Achados cobertos:** EST-9, EST-10 (high, consensus) · EST-11, EST-13 (medium).
**Top risks:** (1) outbox mal feito duplica jobs — o padrão de dedup por `singletonKey` já usado nos webhooks é a mitigação, e o ingest já tem idempotência em três eixos com recuperação de corrida 23505 para absorver duplicatas; (2) TTL de claim curto demais faz reaper competir com worker vivo — o TTL sai da duração p99 medida do sync, não de chute.

---

## M7 — [ ] Tirar trabalho pesado do request path + backpressure por custo

**Objective:** Parar de executar trabalho pesado no caminho da requisição e parar de tratar todas as rotas
como se custassem o mesmo. Hoje parsing de PDF/OCR/office/vídeo roda **dentro do handler de upload**, antes
do enqueue (`documents-write.ts:106`); `POST /v1/wiki/agent/run` concatena todos os documentos de uma
coleção em uma string e extrai na thread da requisição (`documents.ts:217`), sem kill switch, shipado há
poucos dias; o rate limiter é RPM uniforme por chave (`rate-limit.ts:94`), então um GET e uma resposta de
LLM de minutos dividem o mesmo balde, sem cap de concorrência; INSERTs de analytics fire-and-forget sem
cap disputam o pool com o caminho de requisição; e o sync de conector é estritamente serial.

**Definition of Done:**
- [ ] Upload multipart **defere** extração para o worker; o handler aceita, persiste e enfileira. Latência p95 do upload medida antes/depois. [ESC-11]
- [ ] `POST /v1/wiki/agent/run` é limitado (fan-out com teto) e tem kill switch. [ESC-14, DEL-13]
- [ ] O feed sempre-ligado de link-graph da wiki tem kill switch (se ainda existir após M2). [DEL-12]
- [ ] Rate limiting passa a ter peso por custo de rota **e** cap de concorrência para trabalho de LLM em voo — os dois eixos, não só RPM. [EST-2, ESC-17]
- [ ] Analytics fire-and-forget tem cap de in-flight e/ou batelamento; deixa de ser INSERT solto por query. [EST-3]
- [ ] Sync de conector ganha concorrência limitada em vez de serial estrito. [ESC-21]
- [ ] Caches ganham bound por **bytes** (não só por contagem de entradas — o cache atual limita 10k entradas cujos tamanhos variam ~5 ordens de grandeza) e as sessões MCP ganham sweep por idle TTL. [EST-4, EST-5]
- [ ] O risco MEDIUM aceito de extração síncrona no upload, que envelheceu por várias versões de roadmap sem reavaliação, é **fechado ou re-aceito por escrito com a medida atual**. [SIS-5]
- [ ] Wiring triad: callers em produção; testes de integração com carga; saturação do event loop, profundidade de fila e uso de cache em bytes observados.

**Dependencies:** M6 (deferir extração para o worker pressupõe o outbox e a config de fila corretos).
**milestone_id:** `M7`
**Achados cobertos:** ESC-11, ESC-14 (high) · ESC-17, ESC-21, EST-2, EST-3, EST-4, EST-5, DEL-12, DEL-13, SIS-5 (medium).
**Top risks:** (1) deferir extração muda o contrato observável — o cliente deixa de saber na resposta do upload se o arquivo é parseável; a mudança precisa de status/erro explícito no ciclo de vida do documento e entra no contrato de consistência do M8; (2) cap de concorrência mal dimensionado degrada throughput — sai de medida sob carga, com o baseline do M4/M5 já disponível.

---

## M8 — [ ] Deleção de superfícies mortas + política de `@deprecated` executável

**Objective:** Instalar a capacidade que o codebase nunca demonstrou: subtrair. Zero anotações
`@deprecated` existem em 981 arquivos e 8 gerações de roadmap, então nada superseded é visível por
máquina — 10+ superfícies "legacy" existem só em prosa. Concretamente: `rerank=true` é capacidade
documentada da API que resolve para passthrough identidade em todo deployment; `@huggingface/transformers`
só é alcançável por `createLocalReranker`, que nenhum deployment, CI, dogfood ou teste de integração
seleciona; `@usetheo/rag/eval` é subpath público com zero importadores de produção; `Pipeline.ingest` se
autodescreve como superfície de compatibilidade, tem zero callers de produção e nenhum marcador; e
`THEORAG_SEMANTIC_CACHE` tem 31 dias, está off em todo ambiente, e o gate de habilitação documentado
nunca é executado por CI.

**Definition of Done:**
- [ ] `rerank=true` **funciona** (reranker real selecionável e exercitado) **ou** sai do contrato público — a auditoria é indiferente a qual; o que não pode continuar é capacidade documentada que é no-op silencioso. [DEL-7]
- [ ] `@huggingface/transformers` + `createLocalReranker`: exercitado por CI/dogfood ou removido junto com a dependência. [DEL-6]
- [ ] `@usetheo/rag/eval`: removido do `exports` público ou justificado por escrito (é publicado Apache-2.0, então consumidor externo é possível — a recomendação da auditoria é "remover ou registrar o porquê", não "deletar"). [DEL-9]
- [ ] `Pipeline.ingest`/`ingestImpl` ganha `@deprecated` com versão de remoção declarada, ou é removido. [DEL-10]
- [ ] `THEORAG_SEMANTIC_CACHE`: o gate documentado passa a rodar em CI, ou a flag e o caminho saem. Nenhuma flag sobrevive a este milestone sem **data de sunset ou link de issue**. [DEL-14]
- [ ] Política de deprecação escrita e **executável**: convenção `@deprecated` + check automatizado que falha quando uma superfície marcada passa da versão de remoção declarada. Prosa não conta.
- [ ] Wiring triad: o check de deprecação roda em CI; a remoção de cada superfície é provada por `/code-quality` sem símbolo órfão; CHANGELOG sob `§ Removed`/`§ Deprecated`.

**Dependencies:** M2 (a excisão do GraphRAG já remove parte das superfícies mortas; o que sobra é o resíduo).
**milestone_id:** `M8`
**Achados cobertos:** DEL-6, DEL-7, DEL-9, DEL-10, DEL-14 (medium).
**Top risks:** (1) remover subpath público é quebra semver de novo — agrupar com o major do M2 se o timing permitir, ou declarar bump próprio; (2) "exercitar em CI" pode virar teste-teatro que executa sem asserir — o DoD exige que o teste **falhe** se a capacidade regredir.

---

## M9 — [ ] Fronteiras, DIP e contratos publicados

**Objective:** Fechar a cauda de fronteira que a auditoria classificou como "dobrada por conveniência, não
quebrada por ignorância" — nenhum é podridão arquitetural, todos compõem para lá se ficarem. `worker.ts`
é um arquivo de 1165 LOC que mistura composition root (permitido) com **regra de negócio** de supersessão
de re-ingest e a janela de corrida de deleting/cancel (não permitido); a fábrica do `pg.Pool` vive dentro
do entrypoint HTTP e o worker importa `server.ts` dinamicamente, sendo impedido de subir um listener
apenas por um guard `import.meta.url === argv[1]`, enquanto `api-persistence` (138 LOC) existe exatamente
para isso; `pg.Pool` — tipo concreto de driver de terceiro — está na API pública publicada de
`@usetheo/rag/retrievers` e `/pipeline`, então um major do `pg` é um major do `@usetheo/rag`; o único
`let` de escopo de módulo em 859 arquivos é um semáforo global de ffmpeg semeado de `process.env` sem seam
de reset; e a ADR D5 adiou uma extração de `_internal` cross-domain "até o 3º consumidor" — o 3º consumidor
shipou e a migração nunca aconteceu.

**Definition of Done:**
- [ ] A regra de negócio de supersessão de re-ingest e a janela de corrida saem de `worker.ts` para um módulo de domínio testável isoladamente; `worker.ts` volta a ser composition root. [BND-2]
- [ ] A fábrica do pool sai do entrypoint HTTP para `api-persistence`; o worker deixa de importar `server.ts` dinamicamente. [BND-7]
- [ ] `pg.Pool` sai da assinatura pública de `@usetheo/rag` (porta declarada pelo domínio, adapter injetado) — ou a exposição é registrada em ADR como deliberada, com o custo semver explícito. [BND-5]
- [ ] A migração que a ADR D5 pré-comprometeu é executada: `domain-llm-providers` deixa de alcançar `domain-embedders/_internal/`. [BND-3, DEL-18]
- [ ] O semáforo de ffmpeg ganha seam de injeção/reset; deixa de ser singleton global semeado de env em folha de biblioteca publicada. [BND-6]
- [ ] O barrel `pipeline/index.ts` deixa de contrabandear módulos não declarados: o que resta (`wiki`) ganha subpath próprio em `exports` ou a decisão é registrada. [BND-4, DEL-4]
- [ ] O contrato de consistência visível ao cliente é **publicado**: o que 202 garante, quando o documento fica pesquisável, a semântica de status, e a janela de invisibilidade do re-ingest. Consome as ADRs 0007 e 0009 já promovidas em M6 (não as re-promove) e as traduz em contrato público — documentação de API + OpenAPI, não só ADR interna. [SIS-1]
- [ ] Wiring triad: callers de produção; testes de fronteira que falham se a direção de import regredir (import-linter ou equivalente, já instalado); a decisão de fronteira é verificável por ferramenta, não por revisão humana.

**Dependencies:** M2 (a excisão muda a forma do barrel), M3 (a resiliência toca os mesmos provider seams), M7 (deferir extração muda o contrato de consistência que este milestone publica).
**milestone_id:** `M9`
**Achados cobertos:** BND-2, BND-3, BND-4, BND-5, BND-6, BND-7 (medium) · DEL-4, DEL-18 (medium) · SIS-1 (medium).
**Top risks:** (1) tirar `pg.Pool` da API pública é quebra semver — agrupar com o major do M2 se possível; (2) mover regra de negócio de `worker.ts` sem teste prévio arrisca regressão silenciosa na supersessão de re-ingest — escrever o teste caracterizando o comportamento atual ANTES de mover (a regra é justamente a mais difícil de testar hoje, que é o motivo do achado).

---

## M10 — [x] Harness de eval que realmente mede: corpus auto-contido, juiz LLM, baseline em CI

**Objective:** Fechar a distância entre o harness que temos e a medição que o v9 exige. As métricas
determinísticas estão prontas e em paridade com SOTA (`recall@k`, `precision@k`, `MRR`, `nDCG@k`,
`hitRate@k`, 22 testes sem mock), mas **não há o que medir**: os três corpora de eval-live têm 2 casos
cada e **todos os gold IDs são template `<...>`**, o baseline nunca foi commitado e o `eval.yml` está
inativo. Consequência medida (#183): o M0 do `ROADMAP-v3.md` está `[x]` afirmando "proven against real
pgvector", e essa prova não é reprodutível, não está registrada e não roda em CI — e o M1 daquele
roadmap declara herdar dela. Um harness sem dado produz confiança falsa, que é pior que nenhuma. Isto
é também pré-condição da restrição "otimização sem medida prévia" deste roadmap: sem baseline, M4–M7
não têm como fechar seus DoDs.

**Definition of Done:**
- [ ] Golden set **auto-contido** no padrão `(corpus, queries, qrels)` — o harness **ingere o próprio corpus** antes de medir, como faz o `BeirEvaluator` (`knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/benchmarks/beir.py:66-71`). Nenhum gold ID em template; nenhuma dependência de banco pré-populado por um operador.
- [ ] Nível de juiz LLM sobre o **provider seam que já existe**: faithfulness (binário), answer-relevancy (binário), correctness (1–5, corte ≥ 4). Sem adotar RAGAS/DeepEval como dependência de runtime — a ADR D2 de `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md` documenta a razão, e o `r2r`, que usa RAGAS, o mantém cookbook-only.
- [ ] `baselines/eval-baseline.json` **commitado** a partir de uma execução real. Sem ele, `compareToBaseline` é código sem consumidor.
- [ ] `eval.yml` sai de `.reference` e vira gate: nível determinístico em todo PR (sem chave, sem LLM); nível de juiz agendado, com chave, fora do caminho crítico.
- [ ] Texto do M0 e do M1 de `ROADMAP-v3.md` corrigido para descrever o que existe (fecha #183).
- [ ] Wiring triad: runner chamado pelo CI; teste de integração do harness contra pgvector real; métrica de runtime do próprio eval (duração e custo em tokens do nível de juiz).

**Dependencies:** M2 (a excisão do GraphRAG removeu o substrato que os três datasets `graphrag-*` de `eval/datasets/` descrevem — refazer o corpus depende dela ter acontecido, e aconteceu).

**milestone_id:** `M10`

**Top risks:** (1) o nível de juiz consome tokens em CI — mitigado mantendo-o fora do gate de PR e medindo custo por execução dentro do próprio DoD; (2) um golden set curado por quem escreve o código herda o viés de quem o escreve — mitigado usando um corpus público (nfcorpus) como espinha, em vez de perguntas inventadas sobre a nossa própria documentação.

---

## M11 — [x] Cross-validation: nosso eval contra benchmark publicado e contra implementação SOTA

**Objective:** Responder à única pergunta que o M10 não responde: **os nossos números estão certos?**
Um harness pode medir de forma consistente e consistentemente errada. A validação aqui é da
**medição**, não do recuperador: mesmas entradas, duas implementações, os mesmos números — ou uma
divergência que aponta o defeito. Escolhemos BEIR/nfcorpus (dataset default do próprio
`BeirEvaluator`, ~3,6k docs, cabe em CI, e já no formato `corpus+queries+qrels` que o M10 adota, então
os dois milestones compartilham um caminho de dado em vez de dois) e o evaluator do `llama-index` como
referência — que já está clonado na zona de estudo, sem superfície nova de licença.

**Definition of Done:**
- [ ] Comparação **função a função** sobre entradas idênticas (mesmos `retrieved_ids`, mesmos qrels): nossas `recallAtK`/`precisionAtK`/`mrr`/`ndcgAtK`/`hitRateAtK` contra as da referência. Divergência acima da tolerância de ponto flutuante declarada é **defeito nosso** e reprova o milestone.
- [ ] Execução ponta a ponta em nfcorpus com o nosso recuperador, produzindo por consulta os mesmos scores que a referência produz sobre o mesmo conjunto recuperado.
- [ ] Relatório em `docs/benchmarks/` com números, metodologia e **comando de reprodução** — sem o artefato a comparação não é verificável por terceiros, e `.claude/rules/public-copy.md § 4` o exige para qualquer afirmação comparativa.
- [ ] Divergências viram issue ou correção antes de o milestone fechar; "os números diferem e não sabemos por quê" **não** fecha.
- [ ] Wiring triad: o cross-check roda em CI (é determinístico e sem chave); teste que trava a tolerância declarada; a duração entra na métrica do eval.

**Dependencies:** M10 (sem corpus auto-contido e sem baseline não há o que cruzar — mediríamos um harness sem dado contra um com dado, e o resultado não significaria nada).

**milestone_id:** `M11`

**Top risks:** (1) rodar a referência exige Python ao lado do nosso TS — mitigado restringindo a comparação às funções de métrica sobre JSON fixo, que não precisa do pipeline deles de pé; (2) divergência pode vir de convenção e não de defeito (empate de rank, corte de k, tratamento de qrel com grau > 1) — mitigado declarando as convenções ANTES de rodar, para que a comparação teste a implementação e não a interpretação.

> **Adiado deliberadamente — RAGAS como segunda referência.** RAGAS só se distingue no nível de juiz, e
> validar um juiz antes de ele existir e ter rodado é especulação (escada de parcimônia, degrau 1).
> Registrado como candidato de follow-up, **não** agendado como milestone. Nota: usar RAGAS como
> baseline de comparação offline não conflita com a ADR D2 de `eval-harness-blueprint.md`, que rejeitou
> RAGAS como **dependência de runtime** — são decisões diferentes.

---

## Referências state-of-the-art

Já clonadas em `.claude/knowledge-base/references/` (de v5-v8); v9 as reusa e **não** faz passe SOTA novo —
este é um roadmap de remediação com evidência interna, não de capacidade nova. Mapeadas aos milestones que
delas bebem:

| Peer | O que estudar para v9 | Suporta milestone(s) |
|---|---|---|
| `r2r` | Engenharia de serving de RAG em produção: pooling, deferimento de trabalho pesado, resiliência de provider. | M3, M4, M7 |
| `llama-index` | Padrões de batelamento de ingest e de contrato público de biblioteca (o que expor, o que esconder). | M4, M9 |
| `lightrag` | Postura de custo e de índice; o que enxugar quando o grafo sai. | M2, M5 |
| `graphrag` (Microsoft) | Referência da tese que M2 reverte — a ADR de supersessão precisa citar o que a tese exige e o que não foi observado aqui. | M2 |

Fontes primárias externas relevantes (não clonadas, citadas nas ADRs): Nygard, *Release It!* (circuit
breaker, bulkhead — a base `consensus` de M3); o padrão outbox transacional (base de M6).

---

## Grafo de dependências dos milestones

```
M0 (pacote publicado + optional deps)          M1 (fail-fast sem PG + readiness honesta)
 └─> M2 (excisão GraphRAG — semver-major)       ├─> M4 (write path: N+1, pool, batching)
      ├─> M3 (resiliência externa)              │    └─> M5 (índices + paginação + retenção)  <── também M2
      ├─> M5 (índices)                          └─> M6 (outbox, lease, config de fila)
      ├─> M8 (deleção de superfícies mortas)          └─> M7 (trabalho fora do request path)
      └─> M9 (fronteiras, DIP, contratos)  <──────────────────┘  (M9 também depende de M3 e M7)
      └─> M10 (harness de eval que mede)
           └─> M11 (cross-validation vs BEIR + llama-index)
```

Dois pontos de entrada independentes (**M0** e **M1**), ambos de esforço baixo e blast radius alto — são
os dois que devem ser puxados primeiro. **M2** é a bifurcação estratégica: reduz o escopo de M3, M5, M8 e
M9 ao remover o substrato que os alimenta. **M4 → M5** é a cadeia de performance (dimensiona, depois mede
plano sob concorrência). **M6 → M7** é a cadeia de assincronia (integridade de estado, depois deferimento
de trabalho). **M9** fecha a cauda e depende de quase tudo, por desenho.

## Como conduzir este roadmap

1. `/auto-plan M<N>` com `--roadmap ROADMAP-v9.md` — o orquestrador lê o milestone, deriva o slug e
   persiste `milestone_id` no frontmatter do plano.
2. Cada milestone passa pela cadeia completa: discover (quando houver arte prévia desconhecida) → plan →
   implement → code-quality → review → release.
3. `cycle-release` vira o checkbox pós-merge e escreve `.claude/knowledge-base/roadmap-runs/v9-M<N>-{date}.md`.
4. **Ao final:** re-executar `/loop-system-design --mode full --severity-threshold medium` sobre
   `packages/` e comparar contra o baseline de 2026-07-25 (`system-design-output/system-design.db`).
   Esse diff é a prova do north-star — não a soma dos checkboxes.

## Rastreabilidade

Todo milestone declara os IDs de achado que cobre. Os IDs são estáveis e resolvem no banco da auditoria:

| Prefixo | Tabela | Total no corte C/H/M |
|---|---|---|
| `BND-n` | `boundary_findings` | 7 |
| `EST-n` | `state_findings` | 13 |
| `ESC-n` | `scaling_findings` | 20 |
| `DEL-n` | `deletion_findings` | 15 |
| `SIS-n` | `system_design_findings` | 5 |
| | **Total** | **60** |
| `TRD-n` | `tradeoff_decisions` | 6 com `suggests_adr=1` (todas cobertas) |

Além dos 60, o roadmap puxa **um** achado fora do corte: `BND-10` (`low`) — é a causa-raiz de `BND-1` e
metade da prioridade #1 do relatório, então corrigir um sem o outro deixa a porta aberta. Qualquer outro
`low`/`info` citado no futuro deve carregar justificativa igual, senão o corte de severidade vira ficção.

Consulta: `sqlite3 system-design-output/system-design.db "SELECT id,severity,severity_source,category,file,line,title FROM scaling_findings WHERE id=1;"`

**Nota sobre fontes de threshold:** os achados carregam `severity_source` ∈ {`consensus`, `default`,
`heuristic`}. As fases de escala (15 heuristic / 8 consensus) e de deleção (14 heuristic / 3 consensus,
incluindo ambos os HIGH principais) repousam mais em julgamento que as de fronteira e de fluxo de dados.
Isso não invalida os achados — significa que o milestone que os consome deve **medir antes de corrigir**,
que é por que M5 exige `EXPLAIN ANALYZE` real e M4 exige benchmark antes/depois. Um achado `heuristic` que
a medição refuta fecha como **refutado com evidência** — resultado de primeira classe, não fracasso.
