# Discovery Plan: Multi-format Loaders (PDF + MD + TXT + HTML) — R1.1

> **Version 1.1** — Investiga como `r2r` (Python) e `supavec` (TypeScript) estruturam loaders/parsers para PDF, Markdown, HTML e texto plano, e avalia o ecossistema TypeScript (remark/unified, cheerio/parse5, unpdf/pdfjs) para confirmar ou refutar as escolhas do CLAUDE.md (`unpdf` travado; MD/TXT/HTML em aberto #3). Produz blueprint que permite ao `/to-plan` de R1.1 decidir: (a) interface `Loader` única (DIP) ou impl direta no MVP, (b) confirmar libs por formato com versão pinada + alternativas rejeitadas (Rule 9), (c) shape de output (string vs `Document[]` vs streaming), (d) padrão de fixture-based integration tests que satisfaça o gate `loaded_chunks_count >= 1` por loader.
>
> **v1.1 (2026-06-02):** absorveu MUST FIX EC-1 (Q1 estende escopo para `tests/unit/document/` + nota sobre skip de `test_document_processing.py`), EC-2 (Q5 enumera subclasses via grep sem pré-contar; PDF tem 4 impls), SHOULD TEST EC-3 + EC-4 (2 novos halt-loop checkpoints), DOCUMENT EC-5 (D6 com lista preditiva de allowlist additions). Fonte: `.claude/knowledge-base/reviews/r1-1-loaders-edge-cases-2026-06-02.md`.

**Slug:** `r1-1-loaders`
**Owner:** paulo
**Created:** 2026-06-02
**Last revised:** 2026-06-02 (v1.1)
**Time budget:** ~6h (per-project breakdown em D1)

## Context

Motivação imediata: CLAUDE.md § Roadmap macro declara R1.1 como **Planned**, com gate observável `loaded_chunks_count >= 1` por loader contra fixtures em `tests/integration/loaders/fixtures/`. A decisão sobre PDF está travada (`unpdf`), mas a §"Perguntas em aberto" #3 mantém aberta a escolha para MD/TXT/HTML: usar libs maduras (cheerio/remark/etc) **ou** interface plugável? Quais entram no MVP da lib vs ficam para depois (YAGNI)?

Evidência adicional:
- O contract layer já existe em `src/core/document/` e `src/core/chunk/` (Fase 0 R0.1 entregue) — qualquer Loader precisa produzir output compatível com `CreateDocumentParams` / `Chunk`. Isto NÃO foi inventariado em prior reports (não há `docs/exploration-reports/` ainda).
- Inquebrável Rule 9 ("Não Reinvente a Roda") força avaliar alternativas antes de adotar qualquer lib NEW — fundamental para 3 formatos sem decisão final.
- `.claude/rules/architecture.md` rege a fronteira DIP entre o domínio e infraestrutura externa (libs de parsing são infraestrutura).
- `.claude/rules/testing.md` rege a forma das integration tests por fixtures.
- Pergunta em aberto #3 cita explicitamente `cheerio/remark/etc`; este discovery valida se essas escolhas se sustentam vs alternativas (`markdown-it`, `marked`, `parse5`, `node-html-parser`, `jsdom`, `unified`).

References disponíveis cobrem o problema diretamente:
- `.claude/knowledge-base/references/r2r/py/core/parsers/{text,media,structured}/` tem 30+ parsers incluindo `pdf_parser.py`, `md_parser.py`, `html_parser.py`, `text_parser.py` + interface `AsyncParser[T]` em `py/core/base/parsers/base_parser.py`.
- `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts` mostra um pipeline TypeScript usando `@langchain/community PDFLoader`, `pdf-parse`, e `langchain RecursiveCharacterTextSplitter` — exatamente o que LoopScaleRag está optando por NÃO usar (chunkers próprios, sem `@langchain/textsplitters`).

## Objective

**Produzir um blueprint que permita a `/to-plan {r1-1-loaders}` decidir, com 95% de confiança e citações verificáveis, qual lib e qual interface adotar por formato — confirmando ou refutando a hipótese MVP "unpdf + remark + raw + cheerio".**

Critérios mensuráveis de sucesso para o blueprint:

- [ ] Todas as 9 research questions respondidas com citação `arquivo:linha` em `.claude/knowledge-base/references/` ou URL com snapshot em `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/`
- [ ] Tabela comparativa side-by-side: `r2r` vs `supavec` em 5 eixos (interface, deps, output shape, error handling, test pattern)
- [ ] Avaliação Rule 9 explícita por formato: `ADOPT {lib} v{X.Y.Z}` ou `REJECT (rationale)` ou `DEFER (revisit por que)` — registrada para `unpdf`, MD lib, HTML lib, TXT lib
- [ ] Decisão proposta sobre **interface única `Loader<T>`** vs **impl direta MVP** com ADR justificando (alternatives + consequences)
- [ ] Decisão proposta sobre **output shape** (string | `Document[]` | `AsyncIterable<string>`) com trade-off explícito
- [ ] Padrão de fixture-based integration tests demonstrado: localização de fixtures, formato (real PDF vs sintético), shape de assertion que satisfaz `loaded_chunks_count >= 1`
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/py/core/parsers/text/` | `md_parser.py`, `html_parser.py`, `text_parser.py` | Cobre 3 dos 4 formatos do MVP; interface idiomática |
| `.claude/knowledge-base/references/r2r/py/core/parsers/media/` | `pdf_parser.py` apenas | Cobre o 4º formato; nota: r2r usa `pypdf`/`pdf2image`/OCR (não `unpdf`) — interessante para validar a escolha travada |
| `.claude/knowledge-base/references/r2r/py/core/base/parsers/` | `base_parser.py` | Define `AsyncParser[T]` ABC — material direto para a decisão de interface DIP |
| `.claude/knowledge-base/references/r2r/py/tests/integration/` | `test_documents.py`, `conftest.py` (apenas as partes de ingestão) | Padrão de fixture-based integration test |
| `.claude/knowledge-base/references/r2r/py/pyproject.toml` | apenas seções `[project.dependencies]` e `[project.optional-dependencies.core]` que listam libs de parsing | Mapeamento direto de deps (Corner 2) |
| `.claude/knowledge-base/references/supavec/packages/api/src/controllers/` | `upload-file.ts`, `upload-text.ts` | Pipeline TypeScript completo (multer → parse → chunk → store) |
| `.claude/knowledge-base/references/supavec/packages/api/package.json` | seções `dependencies` apenas | Deps TS de parsing |
| Ecossistema TypeScript externo (web) | `unpdf`, `pdfjs-dist`, `pdf-parse`, `remark`, `unified`, `markdown-it`, `marked`, `cheerio`, `parse5`, `node-html-parser`, `jsdom` | Rule 9 evaluation — confirma ou refuta hipótese MVP |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/parsers/structured/` (csv, json, xls, eml, epub, etc) | Fora do escopo R1.1 (4 formatos: PDF/MD/HTML/TXT); reservado para discoveries futuros (R1.1.b ou similar) |
| `.claude/knowledge-base/references/r2r/py/core/parsers/text/{css,js,python,ts}_parser.py` | Não são formatos de documento RAG canônicos; YAGNI |
| `.claude/knowledge-base/references/r2r/py/core/agent/`, `providers/`, `main/` | Camadas acima da Loader; não relevantes para R1.1 |
| `.claude/knowledge-base/references/r2r/services/` | Microsserviços auxiliares; loaders estão em `py/core/` |
| `.claude/knowledge-base/references/r2r/docker/`, `deployment/`, `docs/` | Build/deploy/marketing |
| `.claude/knowledge-base/references/supavec/apps/web/` | Frontend Next.js — fora da camada de ingestão |
| `.claude/knowledge-base/references/supavec/eval/`, `supabase/`, `turbo.json` | Tooling não relacionado a parsers |
| Chunking interno do loader (e.g., `RecursiveCharacterTextSplitter` em supavec) | R1.2 (Chunkers) é discovery separado; loaders e chunkers são componentes independentes do pipeline |
| Qualquer projeto NÃO clonado em `.claude/knowledge-base/references/` para análise de código-fonte | Cross-Project Rule: nunca afirmar feature sem ler a fonte; libs externas são analisadas via web (snapshot-based) |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** `r2r` 3h | `supavec` 1h | Web research (prior_art) 2h | Total ~6h.

**Rationale:** `r2r` tem o ecossistema de parsers mais rico e direto (4 formatos cobertos com interface ABC + integration tests reais), justificando o maior orçamento. `supavec` é menor mas é o único exemplo TypeScript no mesmo idioma do projeto-alvo. Web research consome 2h porque 3 dos 4 formatos têm pergunta de lib em aberto (#3) e cada Rule 9 evaluation requer comparar 3-5 candidatos.

**Alternatives considered:**
- "Igualar 2h cada" — rejeitado: r2r tem 5× mais material relevante que supavec.
- "Pular web research e usar só refs locais" — rejeitado: refs locais são em Python (r2r) ou usam langchain (supavec); a decisão final do projeto é em TypeScript SEM langchain — só web research valida a escolha de lib.
- "Investigação só de PDF (1 formato)" — rejeitado: R1.1 escopa os 4 formatos; cortar formatos seria scope-creep reverso e quebraria o gate.

**Stop condition — per question (mandatory):** Quando uma Fase A retorna 0 hotspots após 3 retries com variantes de query (e.g., padrão→kind-based→path alternativo→escopo mais largo), marca a pergunta BLOCKED com razão "Fase A exhausted — no hotspots found" e segue. NUNCA preencher com hotspots não relacionados de outra pergunta.

**Stop condition — per project (mandatory):** Quando o orçamento de um projeto esgota com N perguntas pendentes, marca todas as remanescentes daquele projeto como BLOCKED com razão "budget exhausted" e avança para o próximo. Web research segue mesma regra: cada prior_art Q tem até 40 min; se WebSearch retornar 0 candidatos relevantes após 3 query variants, marca BLOCKED.

**Anti-pattern:** NUNCA fabricar respostas Fase B nem citar URL sem snapshot. Honest BLOCKED com razão é obrigatório (Inquebrável Rule 3). Para web: NUNCA citar URL fora do allowlist; se domínio relevante (npmjs subdomain, docs.cheerio.io, etc) não estiver listado, executor adiciona com inline rationale em `.claude/rules/discover-web-allowlist.txt` antes de citar.

**Consequences:** halt-loop pára de iterar num projeto quando seu orçamento esgota, mesmo com perguntas BLOCKED. O blueprint surface-arão explicitamente em `## Blocked questions (if any)` — viram seed do próximo discovery (`r1-1-loaders-b` se necessário).

### D2 — Investigation depth

**Decision:** **Read end-to-end** para os 4 parsers do r2r e o `base_parser.py` ABC (são arquivos pequenos, < 200 linhas cada). **Grep + Read selectivo** para `r2r/py/tests/integration/test_documents.py` (arquivo grande; só blocos relevantes a ingest de fixture). **Read end-to-end** para `supavec/packages/api/src/controllers/upload-file.ts` + `upload-text.ts`. Para web (prior_art): Read README + `package.json` + `index.{ts,js}` dos repos GitHub via raw.githubusercontent.com; **NÃO ler** blogs de vendor como contrato (Anti-pattern #13 do cycle-discover).

**Rationale:** parsers individuais são small enough para leitura completa — economiza ida-e-volta. Arquivos de teste e controllers são grandes; grep-then-read evita ler boilerplate Express/pytest. Web research focada em README + entry point captura 95% da informação de API sem cair em blog post drift.

**Alternatives considered:**
- "Grep tudo" — rejeitado: parsers de 50-100 linhas perdem contexto se só grep.
- "Read tudo incluindo testes inteiros" — rejeitado: estouraria orçamento.
- "Confiar em sumários de blog/release notes" — rejeitado por Anti-pattern #13.

**Consequences:** time budget viável; trade-off é que algumas otimizações implementadas em parsers (e.g., chunking interno do `pdf2image`) podem passar despercebidas — aceitável porque R1.2 (Chunkers) cobre essa camada separadamente.

### D3 — Coverage Corner 5 (prior_art) ativo, NÃO deferido

**Decision:** Declarar `prior_art` como 5º corner ativo com 3 perguntas (Q7, Q8, Q9), em vez de marcar `<!-- DEFER-CORNER: prior_art | rationale -->`.

**Rationale:** Rule 9 (Não Reinvente a Roda) é o motivo central deste discovery — a pergunta em aberto #3 do CLAUDE.md É exatamente "qual lib?". Deferir prior_art aqui seria desonesto: gastaria orçamento investigando refs locais (Python/langchain-TS) que NÃO espelham a decisão final (TS sem langchain) sem nunca avaliar os candidatos reais que entrarão no `package.json`.

**Alternatives considered:**
- "Deferir prior_art porque allowlist atual não cobre RAG/JS" — rejeitado: cycle-discover.md v1.1 Anti-pattern #11 permite adicionar domínios com inline rationale durante o execute; deferir agora apenas adia o trabalho.
- "Limitar prior_art a 1 pergunta cumulativa (qual lib por formato?)" — rejeitado: cada formato tem ecossistema distinto (PDF: pdfjs/unpdf/pdf-parse; MD: remark/markdown-it/marked; HTML: cheerio/parse5/node-html-parser); compressão sacrifica granularidade da Rule 9 evaluation.

**Consequences:** o `/discover-execute` precisará adicionar até 5 domínios ao allowlist com rationale (e.g., `js.langchain.com`, `r2r-docs.sciphi.ai` se for citado, possivelmente `developer.mozilla.org` para HTML encoding — mas MDN parcialmente coberta por `www.w3.org` no seed). M2 checker atual valida 4 corners (golden rule lista 4); declarar 5 é forward-compatible — não causa cap. Caso a regra mude para enforce 5, este plano já está alinhado.

### D4 — Web allowlist additions deferred to executor

**Decision:** Não pré-aprovar adições ao `.claude/rules/discover-web-allowlist.txt` neste plano. O executor (`/discover-execute`) adiciona cada domínio JUST-IN-TIME com inline rationale citando este slug + data.

**Rationale:** plano não pode prever exatamente quais URLs serão citados (depende do que WebSearch retornar). Cycle-discover.md v1.1 documenta esse fluxo: adições com rationale são auditáveis e legítimas; pré-popular antecipadamente seria over-engineering (YAGNI).

**Candidate domains que provavelmente serão adicionados** (informativo, não vinculante):
- `js.langchain.com` (comparação com supavec)
- `unpdf.dev` ou similar (se documentação canônica do `unpdf` existir fora de github.com)
- `developer.mozilla.org` (encoding/MIME refs)
- `nodejs.org` (se Buffer/Stream APIs precisarem ser citadas)

**Consequences:** custo extra de ~5 min por adição (rationale + commit-tracked). Aceitável.

### D5 — Convenção DEFER-CORNER

**Decision:** Sintaxe canônica para qualquer corner deferido (não aplicável neste plano — todos os 5 estão ativos): `<!-- DEFER-CORNER: {corner-name} | {rationale-min-20-chars} -->` em uma linha solitária dentro da seção do corner correspondente.

**Rationale:** alinhamento com `discover-plan-golden-rule.md` que reconhece esse marcador como única forma legítima de deferral.

**Consequences:** nenhuma neste plano (corners 100% ativos); regra inscrita para futuros discoveries que herdem esse plano como template.

### D6 — Allowlist additions previsíveis (lista informativa, NÃO pré-aprovada)

**Decision:** Documentar antecipadamente os domínios cuja adição ao `.claude/rules/discover-web-allowlist.txt` é altamente provável durante `/discover-execute`, **SEM pré-aprovar**. Adição segue D4 — JIT pelo executor com inline rationale citando slug + data.

**Rationale:** o seed do allowlist é orientado a LoopDB (k8s/Postgres) e NÃO inclui domínios do ecossistema JS/RAG. Verificação: `grep -E "^npmjs\.com|^www\.npmjs" .claude/rules/discover-web-allowlist.txt` retorna vazio em 2026-06-02. Avisar aqui reduz fricção — executor sabe que parar no primeiro WebFetch a `npmjs.com` (Q7) é procedural, não bug. NÃO viola D4 nem cycle-discover Anti-pattern #11 porque não pré-aprova; apenas antecipa.

**Lista preditiva** (informativa — `/discover-execute` adiciona JIT com rationale citando `r1-1-loaders` + data):

| Domínio | Trigger esperado | Por que provavelmente é necessário |
|---|---|---|
| `npmjs.com` (ou `www.npmjs.com`) | Q7 primeira citação ("npmjs.com pages" já mencionado na coluna Reference de Q7) | Página canônica de cada lib TS (versão, deps, last release); alternativa parcial: ler `package.json` via `raw.githubusercontent.com` (já no seed) |
| `developer.mozilla.org` | Q8 se citar specs de HTML encoding/parsing | MDN é referência canônica para HTML spec quirks; alternativa parcial: `www.w3.org` (já no seed) |
| `nodejs.org` | Q6 se citar Buffer/Stream APIs | Documentação oficial Node — alternativa parcial: `github.com/nodejs/node` (já no seed via `github.com`) |
| `unpdf.dev` (ou similar) | Q9 se documentação canônica do `unpdf` existir fora do GitHub | Possível landing page do projeto; se inexistente, `github.com/unjs/unpdf` (já no seed) cobre |

**Alternatives considered:**
- "Pré-aprovar os 4 domínios neste plano" — rejeitado: violaria D4 ("adições só com rationale do executor") e cycle-discover Anti-pattern #11 ("drive-by domain additions defeat audit").
- "Não documentar, deixar executor descobrir na primeira parada" — rejeitado: executor sem aviso prévio pode interpretar a parada como bug e abrir investigação desnecessária; este D6 transforma a parada em passo procedural conhecido.

**Consequences:** primeira iteração prior_art (Q7) provavelmente parará 1 vez para adicionar `npmjs.com` (≤ 5 min). Aceitável dentro do budget web de 2h. As 3 demais entradas podem ou não disparar; depende do que WebSearch retornar.

**Origem:** EC-5 do edge-case report `.claude/knowledge-base/reviews/r1-1-loaders-edge-cases-2026-06-02.md` (absorvido v1.1).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep / grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | Como o `r2r` testa os parsers de PDF/MD/HTML/TXT contra fixtures? Qual o shape da fixture (arquivo real vs sintético), o setup (Postgres real? mock?), e que asserções confirmam que o parse produziu output não-vazio? **NOTA (EC-1 absorvido v1.1):** `tests/unit/document/test_document_processing.py` está com `pytestmark = pytest.mark.skip("Document processing tests need to be updated to match current implementation")` — derivar pattern dos OUTROS arquivos do mesmo dir (`test_documents.py`, `test_chunks.py`) + cross-reference com `tests/integration/test_documents.py`. | tests | `.claude/knowledge-base/references/r2r/py/tests/unit/document/` (`test_documents.py`, `test_chunks.py`, `test_document_processing.py` — este último SKIPPED, mas leitura ainda útil como referência do shape histórico) + `.claude/knowledge-base/references/r2r/py/tests/integration/test_documents.py` (cross-reference orquestração API) | `grep -rn "parser\|ingest\|fixture\|Parser" .claude/knowledge-base/references/r2r/py/tests/unit/document/ .claude/knowledge-base/references/r2r/py/tests/integration/test_documents.py` (Fase A — query única cobre ambos diretórios) + `find .claude/knowledge-base/references/r2r/py/tests -name "*.pdf" -o -name "*.md" -o -name "*.html" -o -name "*.txt" 2>/dev/null` para localizar fixtures físicas | Ler cada bloco de teste hit (até 5 por arquivo) + `tests/unit/document/conftest.py` + `tests/integration/conftest.py` partes de setup; capturar shape AAA/GWT, mock vs real, fixtures usadas | Tabela: test name → arquivo (`unit/document/...` vs `integration/...`) → fixture path → setup (DB/mock) → assertion → cita `arquivo:linha`. Recomendação derivada: padrão direto aplicável a `tests/integration/loaders/fixtures/` no LoopScaleRag |
| Q2 | Que deps Python `r2r` traz especificamente para parsers (`markdown`, `bs4`, `pypdf`, `pdf2image`, `mistralai`)? Quais versões? Por que essas escolhas (se documentado)? | deps | `.claude/knowledge-base/references/r2r/py/pyproject.toml` + cada parser file | SKIP Fase A — text-shape. Grep `import` em `r2r/py/core/parsers/{text,media}/{md,html,text,pdf}_parser.py` + ler seção `[project.optional-dependencies.core]` do pyproject.toml | Para cada lib citada, capturar versão pinned + comentário/justificativa adjacente (se houver) | Tabela: parser → lib → versão → role (parse/ocr/render) → citação. Identifica análogo TS por formato |
| Q3 | Que deps TS `supavec` usa para o pipeline upload→parse→chunk? Foco em `@langchain/community`, `pdf-parse`, `langchain`, `multer` — qual é responsável por cada formato? | deps | `.claude/knowledge-base/references/supavec/packages/api/package.json` + `upload-file.ts` + `upload-text.ts` | SKIP Fase A — text-shape. Read end-to-end dos 2 controllers + package.json deps | Capturar cada import + uso concreto (qual lib processa qual formato) | Tabela: format → import statement → lib → version. Surface se `@langchain/community PDFLoader` cobre os 4 formatos OU se há gaps |
| Q4 | Onde vivem as fixtures físicas em `r2r/py/tests/`? Estão commitadas no repo? São geradas em CI? Há diretório dedicado? Tamanho aproximado por arquivo? | tools | `.claude/knowledge-base/references/r2r/py/tests/` (recursive) | SKIP Fase A — file-system inventory question. `find .claude/knowledge-base/references/r2r/py/tests -type f \( -name "*.pdf" -o -name "*.md" -o -name "*.html" -o -name "*.txt" \) -exec ls -la {} \;` + `find` para diretórios `fixtures/` ou `data/` | Read `conftest.py` para entender como fixtures são carregadas; ler README de teste se existir | Lista de paths + tamanhos + estratégia (commit vs gerar). Recomendação direta para `tests/integration/loaders/fixtures/` no LoopScaleRag |
| Q5 | Qual o contrato exato da ABC `AsyncParser[T]` em `r2r/py/core/base/parsers/base_parser.py`? Métodos obrigatórios, generics, lifecycle, error handling esperado? Como cada parser herda? **NOTA (EC-2 absorvido v1.1):** PDF sozinho tem 4 impls em `pdf_parser.py` (`OCRPDFParser`, `VLMPDFParser`, `BasicPDFParser`, `PDFParserUnstructured`) — total real de subclasses para os 4 formatos-alvo ≥ 7, NÃO 4. Enumerar via grep sem pré-contar. | techniques | `.claude/knowledge-base/references/r2r/py/core/base/parsers/base_parser.py` + TODAS as subclasses encontradas em `.claude/knowledge-base/references/r2r/py/core/parsers/{text,media}/` para os 4 formatos-alvo | `grep -rn "class.*AsyncParser\[" .claude/knowledge-base/references/r2r/py/core/parsers/` para enumerar TODAS as subclasses (Fase A — sem pré-contar; valor esperado ≥ 7 nos 4 formatos-alvo; se < 4, tentar variante `grep -rn "AsyncParser" .../parsers/` para capturar definições por decorator) | Read `base_parser.py` end-to-end + cada subclasse encontrada relevante para PDF/MD/HTML/TXT, capturando: (a) construtor (DI shape — quais `*_provider`/`config` cada uma exige), (b) método `ingest` (assinatura + corpo), (c) generics `[T]` instanciado (str, bytes, str\|bytes) | Assinatura ABC + diagrama (1 ABC → N subclasses, N reportado explicitamente) + tabela contrato → impl com colunas "DI providers required" e "Generic T instanciado". Material direto para decidir interface `Loader<T>` em TS, incluindo observação: "mesmo formato pode ter múltiplas impls com perfis de DI distintos (e.g., r2r tem 4 PDF parsers: OCR/VLM/Basic/Unstructured, cada um com requisitos diferentes)" |
| Q6 | Qual o shape de output dos parsers? `AsyncGenerator[str, None]` (streaming) vs return `Document[]` vs return `str`? Como upstream consome? Qual o trade-off para um pipeline RAG (chunker → embedder → vectorstore)? | techniques | `.claude/knowledge-base/references/r2r/py/core/parsers/` + `supavec/packages/api/src/controllers/upload-file.ts` | `grep -rn "async def ingest\|yield\|return" .claude/knowledge-base/references/r2r/py/core/parsers/{text,media}/{md,html,text,pdf}_parser.py` + grep `loader.load\|splitter.splitDocuments\|Document` em `upload-file.ts` | Read cada `ingest()` ou equivalente; mapear pipeline upstream (quem consome o output) | Side-by-side: r2r (Python streaming AsyncGenerator) vs supavec (langchain `Document[]` sync). Recomendação para LoopScaleRag TS com trade-off explícito |
| Q7 | **Rule 9 evaluation — Markdown TypeScript:** comparar `remark`/`unified`, `markdown-it`, `marked` para o caso de uso "extrair texto de MD preservando estrutura mínima de headings". Critérios: maintenance recente (last release < 12mo), tamanho do bundle, API ergonômica para extração de texto, dependências transitivas, licença MIT-compatível. | prior_art | github.com/remarkjs/remark, github.com/markdown-it/markdown-it, github.com/markedjs/marked + npmjs.com pages | WebSearch `"remark vs markdown-it vs marked" 2025 OR 2026 typescript text extraction` (3 query variants se 0 hits: por nome individual, por critério "best markdown parser node 2026", por feature "ast manipulation typescript") | WebFetch README + package.json de cada repo. NÃO ler blog posts > 18mo (cycle-discover Anti-pattern #13). Snapshot cada URL citada | Tabela: lib → última release → bundle size → API shape p/ text extraction → dep tree depth → ADOPT/REJECT/DEFER com rationale citando snapshot |
| Q8 | **Rule 9 evaluation — HTML TypeScript:** comparar `cheerio`, `parse5`, `node-html-parser`, `unified`/`rehype` para "extrair texto de HTML descartando script/style". Pergunta crítica: o caso de uso NÃO requer DOM manipulation completa (sem JS, sem layout) — é cheerio over-engineered? | prior_art | github.com/cheeriojs/cheerio, github.com/inikulin/parse5, github.com/taoqf/node-html-parser, github.com/rehypejs/rehype | WebSearch `"cheerio vs parse5 vs node-html-parser" text extraction 2025` (3 variants se 0 hits) | WebFetch README + package.json + minimal example de cada. Validar que cada um faz extração de texto sem JS engine | Tabela: lib → tamanho → API → suporte a streaming → ADOPT/REJECT/DEFER com rationale snapshot-cited |
| Q9 | **Rule 9 evaluation — PDF TypeScript:** confirmar (ou refutar) `unpdf` da CLAUDE.md. Qual lib está por baixo (`pdfjs-dist` provavelmente)? É manutenida (last release < 6mo)? Trabalha em ESM/Node20? Trade-offs vs `pdf-parse` (supavec) e `pdfjs-dist` direto e `pdf2json`? Cobre os edge cases (PDFs com OCR, PDFs criptografados, PDFs grandes)? | prior_art | github.com/unjs/unpdf + comparação com github.com/mozilla/pdf.js (pdfjs-dist) + github.com/modesty/pdf2json | WebSearch `unpdf pdfjs-dist 2025 esm node 20 comparison` + busca específica `unpdf weaknesses limitations` (3 variants) | WebFetch unpdf README + package.json + index entry. Capturar última release, deps transitivas. Comparar com pdf-parse README. Snapshot mandatório por URL | Veredict explícito: `CONFIRM unpdf v{X.Y.Z}` com rationale citando snapshot OU `REFUTE — recomenda {alternativa}` com rationale + escalation flag para CLAUDE.md (decisão travada precisaria de revisão estratégica) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered (1 Q) |
| Dependencies | Q2, Q3 | Covered (2 Qs — uma por ref project) |
| Tools | Q4 | Covered (1 Q) |
| Techniques | Q5, Q6 | Covered (2 Qs) |
| Prior art | Q7, Q8, Q9 | Covered (3 Qs — uma por formato em aberto: MD, HTML, PDF; TXT não precisa de prior_art pois raw decode é trivial e foi consensualmente locked como "raw" no CLAUDE.md) |

**Coverage: 5/5 corners covered (100%)** — distribuição 1-2-1-2-3 dentro do budget (5-10 total, 1-3 por corner).

> Nota M2: o checker atual (`run_discover_plan_score.py` via `check_research_coverage.py`) valida 4 corners (tests/deps/tools/techniques) conforme `discover-plan-golden-rule.md`. A 5ª linha (`prior_art`) é forward-compatible com `cycle-discover.md` v1.1 § Downstream changes #1 e NÃO é causa de cap hoje. D3 acima documenta a escolha de não deferir.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Antes de responder Qx | Path `.claude/knowledge-base/references/{r2r,supavec}/{...}` declarado em Fase A existe (`Path.exists()`) | Marca Qx BLOCKED com razão "path not found"; segue para próximo |
| Antes de responder Q7/Q8/Q9 (prior_art) | Domínio da URL alvo está no `.claude/rules/discover-web-allowlist.txt` OU executor adiciona com inline rationale citando `r1-1-loaders` + data antes de citar | Sem adição → marca BLOCKED com razão "domain not allowlisted" |
| Per-question Fase A budget | Fase A retornou ≥ 1 hotspot OR 3 query-variant retries tentadas | Após 3 retries vazios → BLOCKED com razão "Fase A exhausted" |
| Per-prior_art Q WebSearch budget | WebSearch retornou ≥ 1 candidato OR 3 query variants tentadas | Após 3 retries vazios → BLOCKED com razão "WebSearch exhausted" |
| Por URL citada | Snapshot escrito em `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/{sha256}.md` na MESMA iteração da citação | Sem snapshot → cap em 49 no `/discover-confidence` por `snapshot_missing_or_corrupt`; executor regenera |
| Após responder Qx | Seção do blueprint sob Qx tem ≥ 1 citação (path local OU URL com snapshot) | Re-iterar Qx (1 retry max) |
| Por Q1 — após Fase A+B (EC-3 absorvido v1.1) | Se NENHUM teste exercita um parser concreto sem mock (todo `parser.ingest()` está atrás de `AsyncMock`/`MagicMock`/`patch`), registrar essa observação como evidência explícita na seção Tests do blueprint: "r2r tests parsers at orchestration layer; parsers mocked. Direct parser fixture pattern derived from web research (Q7/Q8/Q9 candidate libs' own test patterns) instead of refs locais." | **NÃO** marcar Q1 BLOCKED — ausência de evidência É evidência (Inquebrável Rule 3). Apenas registrar a observação e seguir |
| Por Q5 — após Fase A (EC-4 absorvido v1.1) | Registrar `enumerated_async_parser_subclasses_count` no blueprint (valor esperado ≥ 7 para os 4 formatos-alvo) | Se Q5 reportar < 4 subclasses sem explicação (variante de grep tentada OU evidência de definição por decorator/registry), recusar emissão de `<promise>BLUEPRINT_COMPLETE</promise>` e iterar Q5 com query variant alternativa |
| Por Q7/Q8/Q9 (prior_art) | Veredict Rule 9 registrado: `ADOPT v{X.Y.Z}` OR `REJECT (rationale)` OR `DEFER (revisit date)` | Sem veredict → cap em 49 por `rule9_verdict_missing`; executor adiciona |
| Mid-loop sanity | Total citações ≥ 1 por 200 palavras de prosa do blueprint | Adicionar citações em parágrafos sub-citados (1 retry max) |
| Per-project time budget | Orçamento do projeto (r2r 3h | supavec 1h | web 2h) NÃO esgotado | Quando esgota → marca todas Qx pendentes daquele "projeto" como BLOCKED "budget exhausted"; avança |
| Antes de emitir `<promise>BLUEPRINT_COMPLETE</promise>` | 5/5 corners do blueprint têm seção populada (Tests/Deps/Tools/Techniques/Prior Art) | Recusa promise; continua iterando |
| Antes de emitir promise | Tabela cross-project (r2r vs supavec) populada com pelo menos 5 linhas (interface, deps, output shape, error, tests) | Recusa promise; continua |

## Acceptance Criteria

- [ ] Todas as 9 research questions respondidas com citação verificável OR explicitamente marcadas BLOCKED com razão honesta
- [ ] Todos os 5 corners (tests / deps / tools / techniques / prior_art) têm seção populada no blueprint
- [ ] Toda citação de `.claude/knowledge-base/references/` aponta para path que existe via `Path.exists()`
- [ ] Toda URL citada tem snapshot correspondente em `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/{sha256}.md` com hash sobre `{url}\n---\n{fetched-content}`
- [ ] Todo domínio web citado consta em `.claude/rules/discover-web-allowlist.txt` (existente OR adicionado pelo executor com inline rationale)
- [ ] Cada pergunta prior_art (Q7/Q8/Q9) registra veredict Rule 9 explícito: ADOPT v{X.Y.Z} / REJECT (rationale) / DEFER (revisit)
- [ ] Pelo menos 1 ADR no blueprint sintetiza decisão arquitetural (interface única vs impl direta MVP)
- [ ] Pelo menos 1 ADR no blueprint sintetiza decisão de output shape (string vs `Document[]` vs streaming)
- [ ] Tabela comparativa side-by-side r2r vs supavec populada com 5+ linhas
- [ ] Time budget respeitado por projeto (r2r 3h | supavec 1h | web 2h)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint salvo em `.claude/knowledge-base/discoveries/blueprints/r1-1-loaders-blueprint.md`

## Global Definition of Done

- [ ] Todas as fases completadas: `/discover-plan` → `/discover-edge-cases` → `/discover-plan-confidence` → `/discover-execute` → `/discover-confidence` → (se necessário) `/discover-improve` → `/discover-confidence` re-score
- [ ] Veredict final `/discover-confidence` registrado no header do blueprint
- [ ] Zero fabricated citations (path local NÃO existe OR URL sem snapshot OR snapshot hash mismatch)
- [ ] Coverage Matrix 100% (5/5 corners ativos OR DEFER-CORNER marker com rationale válido — não aplicável aqui pois D3 declarou 5 ativos)
- [ ] ADRs do blueprint referenciam pelo menos um princípio das regras do projeto:
  - **Inquebrável Rule 9** (Não Reinvente a Roda) — load-bearing para Q7/Q8/Q9
  - **Inquebrável Rule 10** (KISS) — interface única só se 2+ casos concretos justificarem
  - **Inquebrável Rule 11** (YAGNI) — não criar abstração plugável se MVP só tem 1 impl por formato
  - **Inquebrável Rule 13.5** (DIP) — fronteira clara entre `core` (domínio) e libs externas (infraestrutura)
  - `.claude/rules/architecture.md` (se citado)
  - `.claude/rules/testing.md` (citado em Q1 e fixture pattern derivado)
