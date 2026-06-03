# Discovery Plan: Chunkers (recursive + heading-aware) — R1.2

> **Version 1.0** — Investiga como `r2r` (Python) implementa um ecossistema de text splitters maduro (RecursiveCharacterTextSplitter, MarkdownHeaderTextSplitter, HTMLHeaderTextSplitter, TokenTextSplitter) e como `supavec` (TypeScript) usa `langchain/text_splitter` — o anti-pattern que CLAUDE.md explicitamente refuta. Avalia o ecossistema TypeScript externo (chonkie, llamaindex-ts splitters, semchunk, tiktoken libs) para confirmar ou refutar a decisão travada de "implementação própria heading-aware/recursive sem `@langchain/textsplitters`". Produz blueprint que permite ao `/to-plan` de R1.2 decidir: (a) interface `Chunker` única ou multi-strategy desde dia 1, (b) tokenizer impl (`tiktoken` confirmed vs alternativas TS), (c) padrão de chunking heading-aware aproveitando o `LoadedChunk.meta.headingPath` shipped por R1.1, (d) padrão de fixture-based test que satisfaça o gate `chunks_within_token_budget == 100%` + `5-15 chunks for 5kB doc`.

**Slug:** `r1-2-chunkers`
**Owner:** paulo
**Created:** 2026-06-03
**Time budget:** ~6h (per-project breakdown em D1)

## Context

Motivação imediata: CLAUDE.md § Roadmap macro declara R1.2 como **Planned** após R1.1 (Done 2026-06-02), com gate observável `chunks_within_token_budget == 100%` E `5-15 chunks for 5kB doc`. Decisões travadas: **Chunking** = "implementação própria (heading-aware/recursive). Sem dep `@langchain/textsplitters` no MVP"; **Tokenizer** = "`tiktoken` (native binding)". Ambos são local-strategic — discovery pode confirmar/refinar mas o pivot é improvável sem evidência forte.

Evidência adicional:

- **R1.1 (Loaders) shipped** com `LoadedChunk { meta: { sourceUri, chunkIndex, pageNumber?, headingPath?, ... } }`. R1.1 loaders MD (remark) e HTML (rehype) já populam `headingPath` via section-walk em mdast/hast. **Chunkers PODEM aproveitar** essa metadata para chunking heading-aware sem reparsear o documento — invariante operacional que esse discovery vai verificar contra r2r.
- **R1.1 review findings (5 MAJORs)** — particularmente F-arch-1 (extract `_section-walk.ts` helper between MD + HTML loaders): discovery deve surfacear se chunkers seguirão o mesmo pattern (3º walker → Rule of 3 trigger).
- **CLAUDE.md § Componentes do pipeline**: chunking strategy travada como "implementação própria"; mas o motivo travado precede R1.1 shipping. Discovery pode reavaliar se Rule 9 evaluation de TS libs maduras (chonkie-ts, llamaindex-ts, semchunk) muda o trade-off — embora a expectativa seja CONFIRM da decisão.
- **Pergunta em aberto #6 (LLM provider)** bloqueia R1.5 (pipeline orchestrator); este discovery NÃO toca esse problema, mas a saída de chunkers (chunks com `token_count`) será consumida por embedders (R1.3 finish) que precedem R1.5.
- References disponíveis: `r2r/py/shared/utils/splitter/{__init__,text}.py` (6 splitter classes inclusive `MarkdownHeaderTextSplitter` que é load-bearing dado que R1.1 emite `headingPath`) + `r2r/py/tests/unit/document/test_chunks.py` + `supavec/packages/api/src/controllers/{upload-file,upload-text,overwrite-text,resync-file}.ts` (4 controllers usando `RecursiveCharacterTextSplitter`).
- **Regra contracts-and-integration-tests-golden-rule** entrou em vigor 2026-06-03 (efeito para planos novos). R1.2 implementation plan PRECISARÁ ter `## Integration Tests` section formal — discovery NÃO precisa dela (é discovery plan, golden rule só atinge implementation plans), mas o blueprint deve surfacear dados suficientes para popular a seção downstream.

## Objective

**Produzir um blueprint que permita a `/to-plan r1-2-chunkers` decidir, com 95% de confiança e citações verificáveis, qual interface + tokenizer + chunking strategies adotar — confirmando ou refutando a hipótese MVP "Chunker interface + 2 impls (RecursiveCharacterChunker + HeadingAwareChunker) usando tiktoken".**

Critérios mensuráveis de sucesso para o blueprint:

- [ ] Todas as 8 research questions respondidas com citação `arquivo:linha` em `.claude/knowledge-base/references/` ou URL com snapshot
- [ ] Tabela comparativa side-by-side: `r2r` (Python multi-strategy splitter) vs `supavec` (TypeScript langchain RecursiveCharacterTextSplitter) em 5 eixos (interface, deps, token budget enforcement, heading awareness, test pattern)
- [ ] Avaliação Rule 9 explícita por candidato TS: `ADOPT {lib} v{X.Y.Z}` OR `REJECT (rationale)` OR `DEFER (revisit por que)` — registrada para chonkie-ts, llamaindex-ts splitters, semchunk, AND tiktoken alternatives (`tiktoken` confirm vs `js-tiktoken` / `gpt-tokenizer`)
- [ ] Decisão proposta sobre **interface única `Chunker`** vs **multi-strategy plugin** com ADR justificando (alternatives + consequences)
- [ ] Decisão proposta sobre **leveraging `LoadedChunk.meta.headingPath`** vs **re-walk** do documento para chunking heading-aware (operacional para R1.1 → R1.2 wiring)
- [ ] Decisão proposta sobre **shape de input/output** do Chunker — consome `AsyncIterable<LoadedChunk>` (R1.1 output)? Produz `AsyncIterable<Chunk>` (R0.1 contract schema)?
- [ ] Padrão de fixture-based integration test demonstrado: localização, formato (real docs vs sintético), shape de assertion que satisfaz `chunks_within_token_budget == 100%` AND `5-15 chunks for 5kB doc`
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/` | `__init__.py`, `text.py` end-to-end | 6 splitter classes (TextSplitter ABC + 5 concrete) — single source of truth para r2r chunking |
| `.claude/knowledge-base/references/r2r/py/tests/unit/document/` | `test_chunks.py` apenas | Padrão de fixture-based splitter test (verificado em R1.1 discovery que existe; estava parcialmente skipped naquele momento) |
| `.claude/knowledge-base/references/r2r/py/core/providers/database/` | `chunks.py` apenas — só para verificar shape de Chunk persistido | Cross-reference com R0.1 contract `ChunkSchema` |
| `.claude/knowledge-base/references/r2r/py/pyproject.toml` | seções `[project.dependencies]` + `[project.optional-dependencies.core]` que listam libs de splitting | Mapeamento de deps Python (Corner 2) |
| `.claude/knowledge-base/references/supavec/packages/api/src/controllers/` | `upload-file.ts`, `upload-text.ts`, `overwrite-text.ts`, `resync-file.ts` (4 arquivos) | Padrão TS usando langchain RecursiveCharacterTextSplitter — anti-pattern que LoopScaleRag NÃO segue mas deve documentar honestamente |
| `.claude/knowledge-base/references/supavec/packages/api/src/middleware/` | `upload-file/validate-request.ts`, `resync-file/validate-request.ts` | Validação Zod de `chunk_size`/`chunk_overlap` — padrão de config public surface |
| `.claude/knowledge-base/references/supavec/packages/api/package.json` | dep `langchain ^0.3.8` apenas | Custo de incluir langchain — verifica peso (transitive deps) que justifica REJECT em LoopScaleRag |
| Ecossistema TypeScript externo (web) | `chonkie` (chonkie-ts wrapper), `llamaindex-ts` splitters module, `semchunk`, `tiktoken`, `js-tiktoken`, `gpt-tokenizer` | Rule 9 evaluation — confirma/refuta hypothesis "roll our own + tiktoken native" |
| **Cross-reference local** | `src/loaders/types.ts` (R1.1 shipped), `src/core/chunk/{chunk,chunk-metadata}.ts` (R0.1 shipped) | Não em references/ mas relevante para wiring decisions; NOT counted in time budget |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/parsers/` | Coberto por R1.1 discovery; out of scope para chunkers |
| `.claude/knowledge-base/references/r2r/py/core/agent/`, `providers/`, `main/` | Camadas acima da Chunker (orchestration, LLM, API routing); fora R1.2 |
| `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py` classes que NÃO usaremos: `SentenceTransformersTokenTextSplitter`, `KonlpyTextSplitter`, `LatexTextSplitter`, `MarkdownTextSplitter` (não-header variant), `NLTKTextSplitter`, `PythonCodeTextSplitter`, `RecursiveJsonSplitter`, `SpacyTextSplitter` | MVP R1.2 só precisa de RecursiveCharacter + MarkdownHeader (+ TokenTextSplitter para budget enforcement); estudar as outras é scope creep. Honest: ler a definição da classe para confirmar nomeação e estrutura, mas NÃO ler o corpo completo. |
| Streaming-as-generator dentro do chunker (out-of-scope MVP — chunker consome `AsyncIterable` mas pode emit `Chunk[]` se mais simples) | YAGNI — postergar streaming nativo até medição mostrar necessidade |
| Semantic chunking (embedding-based) | YAGNI — Fase 2+ feature; R1.2 MVP é character/token/heading-based only |
| `supavec/eval/`, `supabase/`, `turbo.json`, `apps/web/` | Não relacionado a chunking |
| Qualquer projeto NÃO em `.claude/knowledge-base/references/` para análise de código-fonte | Cross-Project Rule: nunca afirmar feature sem ler a fonte; libs externas TS são analisadas via web (snapshot-based) |
| **R1.1 review findings absorption** | Fora deste discovery — pertence ao `/to-plan r1-2-chunkers` (implementation plan T0 phase) |
| **CLAUDE.md `tiktoken` lock revision** | Out-of-scope alteração estratégica; discovery só CONFIRM ou flag-escalate se evidence for forte |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** `r2r` 3h | `supavec` 1h | Web research (prior_art) 2h | Total ~6h.

**Rationale:** `r2r/py/shared/utils/splitter/text.py` é arquivo único de 1200+ linhas com 6 classes — leitura end-to-end consome tempo mas é load-bearing porque MarkdownHeaderTextSplitter é o pattern direto que LoopScaleRag precisará espelhar (e que R1.1 LoadedChunk.meta.headingPath habilita a ser MAIS simples). Supavec serve como anti-pattern check: 4 controllers de ~150 linhas cada (~500 linhas total) confirmando o custo da escolha langchain — 1h suficiente. Web research 2h porque tokenizer + chunking ecosystem TS evoluiu rapidamente em 2025-2026 (chonkie é nova; llamaindex-ts splitters foram refatorados; tiktoken vs alternatives wasm/native trade-off recente).

**Alternatives considered:**
- "r2r 4h + supavec 0h" — rejeitado: supavec confirma com evidência local o custo langchain (transitive deps, bundle size); sem ele a justificativa "roll our own" fica em hipótese.
- "Pular web research, confiar em CLAUDE.md decisões" — rejeitado: travas precisam de revalidação periódica; chonkie/semchunk são genuinamente novos (post-CLAUDE.md draft) e podem mudar trade-off.
- "Investigação só de Markdown + Token (2 strategies)" — rejeitado: R1.1 emit `headingPath` para HTML também via rehype; chunker heading-aware deve cobrir ambos. Studying r2r `HTMLHeaderTextSplitter` paga overhead.

**Stop condition — per question (mandatory):** Quando uma Fase A retorna 0 hotspots após 3 retries com variantes de query, marca a pergunta BLOCKED com razão "Fase A exhausted — no hotspots" e segue. NUNCA preencher com hotspots não relacionados.

**Stop condition — per project (mandatory):** Orçamento esgotado → marca remaining Qs daquele "projeto" (r2r / supavec / web) como BLOCKED "budget exhausted". Para web: per-Q WebSearch budget 40 min; 3 query variants se 0 hits.

**Anti-pattern:** NUNCA fabricar respostas Fase B nem citar URL sem snapshot. Honest BLOCKED com razão é obrigatório (Inquebrável Rule 3). Para web: NUNCA citar URL fora do allowlist; adicionar com inline rationale citando `r1-2-chunkers` + data antes de citar.

**Consequences:** halt-loop pára num projeto quando orçamento esgota; blueprint expõe BLOCKED em seção dedicada — viram seed do próximo discovery (`r1-2-chunkers-b` se necessário).

### D2 — Investigation depth

**Decision:** **Read end-to-end** para `r2r/py/shared/utils/splitter/text.py` classes `TextSplitter`, `CharacterTextSplitter`, `RecursiveCharacterTextSplitter`, `MarkdownHeaderTextSplitter`, `TokenTextSplitter` (5 classes target). **SKIM** das outras (read only class signature + docstring para confirmar Out-of-Scope). **Grep + Read seletivo** para `r2r/py/tests/unit/document/test_chunks.py` (blocos relevantes a splitter — não tudo). **Read end-to-end** para `supavec/packages/api/src/controllers/upload-file.ts` (canonical) + **skim** para os 3 outros controllers (mesmo padrão). Para web (prior_art): Read README + `package.json` via raw.githubusercontent.com; **NÃO ler** blog vendor como contrato (cycle-discover Anti-pattern #13).

**Rationale:** target classes do r2r são 100-200 linhas cada (~700 total) — manageable. Test file é grande; grep-then-read evita ler boilerplate pytest. Web research focada em README + entry point captura 95% da API sem cair em blog post drift.

**Alternatives considered:**
- "Grep tudo" — rejeitado: classes complexas (recursive logic) perdem contexto sem leitura completa.
- "Read tudo incluindo testes inteiros" — rejeitado: orçamento.
- "Confiar em release notes de chonkie/llamaindex-ts" — rejeitado por Anti-pattern #13.

**Consequences:** time budget viável; trade-off é que optimizations menores em outras classes do r2r podem passar despercebidas — aceitável porque R1.2 MVP não vai shippar 6 chunkers.

### D3 — Coverage Corner 5 (prior_art) ATIVO, NÃO deferido

**Decision:** Declarar `prior_art` como 5º corner ativo com 2 perguntas (Q7, Q8), em vez de marcar `<!-- DEFER-CORNER: prior_art | rationale -->`.

**Rationale:** Inquebrável Rule 9 (Não Reinvente a Roda) é load-bearing para R1.2 porque CLAUDE.md "Chunking | implementação própria" é decisão travada MAS reposicionável se Rule 9 evaluation mostrar TS lib madura ADOPT-able. Mesmo se CONFIRM (esperado), a evaluation precisa ser feita para o blueprint defender a escolha contra reviewers futuros. Espelho de R1.1 discovery D3.

**Alternatives considered:**
- "Deferir prior_art porque CLAUDE.md já travou" — rejeitado: travas locais (não strategic) podem ser revisadas com evidência; sem Rule 9 evaluation no blueprint, o `/to-plan` downstream não tem documentação para citar "rejected X because Y".
- "Limitar prior_art a 1 pergunta cumulativa" — rejeitado: tokenizer (Q8) é dimensão distinta de chunker (Q7); cada uma merece avaliação Rule 9 separada.

**Consequences:** executor adiciona até 3 domínios ao allowlist com inline rationale (provavelmente nenhum — npmjs/registry/github já presentes do R1.1). M2 checker atual valida 4 corners; declarar 5 é forward-compatible — não causa cap.

### D4 — Web allowlist additions deferred to executor

**Decision:** Não pré-aprovar adições. `/discover-execute` adiciona cada domínio JUST-IN-TIME com inline rationale citando `r1-2-chunkers` + data.

**Rationale:** R1.1 já adicionou `www.npmjs.com` + `registry.npmjs.org` (commit `92f8180`); cobertura para R1.2 prior_art (Q7/Q8). Improvável precisar de novos domínios; mas se chonkie tiver doc canônica em `chonkie.ai` ou similar, executor adiciona JIT.

**Consequences:** custo extra de ~5 min por adição (rationale + commit). Provavelmente zero adições.

### D5 — Convenção DEFER-CORNER

**Decision:** Sintaxe canônica (não aplicável neste plano — todos 5 corners ativos): `<!-- DEFER-CORNER: {corner-name} | {rationale-min-20-chars} -->`.

**Rationale:** Alinhamento com `discover-plan-golden-rule.md`. Regra inscrita para futuros discoveries.

**Consequences:** Nenhuma neste plano.

### D6 — Cross-reference com R1.1 (Loaders) shipped

**Decision:** Discovery NÃO investiga `src/loaders/` (R1.1) nem `src/core/chunk/` (R0.1). Esses módulos são DADO (consumed pelo R1.2 implementation, não pelo discovery). Discovery foca apenas em references/ + web.

**Rationale:** Discover-execute boundary-check hook bloqueia writes em references/; mas leituras de `src/` são allowed. **PORÉM** investigar `src/` no discovery confunde escopo (discovery = aprender de outros; implementation = aplicar). O `/to-plan` downstream lerá `src/loaders/types.ts` + `src/core/chunk/chunk.ts` naturalmente. Discovery cita esses paths como "consumed by implementation" mas NÃO investiga.

**Alternatives considered:**
- "Adicionar Q9 sobre `LoadedChunk` shape" — rejeitado: shape já é dado (commit `7c52b21`, R1.1 T0.1); discovery não vai re-decidir.

**Consequences:** blueprint cita `LoadedChunk` + `Chunk` schemas como contratos a respeitar mas não investiga. Downstream `/to-plan` faz a wiring real.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | Como `r2r` testa os splitters (round-trip integrity, token budget enforcement, edge cases como input vazio ou doc menor que chunk_size)? Fixture shape, assertion patterns? | tests | `.claude/knowledge-base/references/r2r/py/tests/unit/document/test_chunks.py` + cross-reference com `tests/integration/test_chunks.py` (existe per R1.1 inventory) | `grep -rn "TextSplitter\|RecursiveCharacterTextSplitter\|chunk_size\|chunk_overlap" .claude/knowledge-base/references/r2r/py/tests/unit/document/test_chunks.py .claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py` + identifica top 5 test blocos | Ler cada teste hit + fixtures setup. Capturar: shape de input doc (string sintético? real?), max_token assertion strategy (count via tokenizer? len? approximate?), edge cases. | Tabela: test name → input shape → splitter class tested → assertion → cita `arquivo:linha`. Padrão derivado direto para `tests/integration/chunkers/`. **EC-3 R1.1 lesson**: se r2r tests mockam tokenizer, registrar a observação como evidência (não BLOCKED) |
| Q2 | Que deps Python `r2r/py/shared/utils/splitter/text.py` importa? Foco: tokenizer (`tiktoken`?), regex helpers, langchain artifacts ainda presentes? Versões pinned no pyproject.toml? | deps | `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py` + `r2r/py/pyproject.toml` | SKIP Fase A — text-shape question. Grep `^import\|^from` em `text.py` + read pyproject.toml deps section | Para cada lib citada, capturar versão + role (tokenize/regex/parse) | Tabela: lib → versão → role → citação. Identifica análogo TS por capability — input para Q7/Q8 prior_art |
| Q3 | Que peso `langchain ^0.3.8` (single dep que supavec usa para text_splitter) impõe em transitive deps? Quantas deps indiretas vêm junto? Bundle size approximate? | deps | `.claude/knowledge-base/references/supavec/packages/api/package.json` + (Fase B) `find supavec/packages/api/node_modules/langchain -name package.json` (read-only — boundary-check OK) | SKIP Fase A — text-shape. Read package.json + find recursive node_modules tree of langchain | Capturar count of transitive deps + approximate disk size se possível | Tabela: langchain → N transitive deps → ~size MB → comparação com 6 unifiedjs deps que R1.1 trouxe. Evidência empírica para REJECT langchain |
| Q4 | Como r2r organiza fixtures e CI para splitter tests? Existe corpus de docs de teste committed? Test commands? | tools | `.claude/knowledge-base/references/r2r/py/tests/unit/document/` + parent dirs | SKIP Fase A — file-system inventory. `find .claude/knowledge-base/references/r2r/py/tests -type f \( -name "*.md" -o -name "*.txt" -o -name "*.html" -o -name "fixtures.py" -o -name "conftest.py" \) 2>/dev/null` | Read conftest.py + any fixtures.py if present; check if test docs commited inline-as-strings vs as separate files | Lista paths + estratégia (commit vs inline). Recomendação direta para `tests/integration/chunkers/fixtures/` no LoopScaleRag — provavelmente "fixtures inline-as-strings" se r2r seguir o pattern de loaders (que era inline). Cross-cita com R1.1 D4 fixtures-physical decision |
| Q5 | Qual o algoritmo step-by-step do `r2r RecursiveCharacterTextSplitter` (linha 421-619 de `text.py`)? Separator hierarchy, recursion logic, overlap strategy? | techniques | `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py` linhas ~290-620 (SplitterDocument + TextSplitter ABC + CharacterTextSplitter + RecursiveCharacterTextSplitter) | `grep -n "^class\|def " .claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py | head -30` para mapa de método | Read end-to-end das 5 classes target. Capturar: separator default list (`["\n\n", "\n", " ", ""]`?), recursion termination, overlap impl, token-count vs char-count discipline | Pseudocode-style step-by-step + edge cases. Material direto para `src/chunkers/recursive-character-chunker.ts` algorithm. Capturar se r2r forkou de langchain — citar copyright/attribution se presente (Inquebrável Rule 9 honesty) |
| Q6 | Qual o algoritmo do `r2r MarkdownHeaderTextSplitter` (linha 664-876)? Como reconhece headings? Output shape? **CRÍTICO**: r2r reparseia o MD vs já recebe AST? — load-bearing porque R1.1 LoadedChunk.meta.headingPath JÁ tem o trabalho feito | techniques | `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py` linhas 664-876 | `grep -n "^class\|def " .../text.py | awk '/MarkdownHeaderTextSplitter/,/^class/'` para escopo método | Read end-to-end. Capturar: input (raw markdown string?), heading detection (regex per heading level?), metadata propagation (heading path nos chunks?) | Pseudocode + diff vs LoadedChunk.meta.headingPath approach. Recomendação: LoopScaleRag `HeadingAwareChunker` pode CONSUMIR `LoadedChunk[]` direto, NÃO reparseia. Evidência de poupança ~50% LoC vs r2r approach |
| Q7 | **Rule 9 — TS chunking libs:** Comparar `chonkie-ts` (chonkie npm wrapper), `llamaindex-ts` `Splitters` module, `semchunk-ts` (se existir), `text-chunker` para "recursive character + heading-aware + token-aware". Critérios: maintenance < 6mo, last release, deps prod count, MIT-compat, support tiktoken, support headings via metadata | prior_art | `github.com/chonkie-ai/chonkie` (Python original) + npm wrapper se existir; `llamaindex-ts` package; web search outros candidates | WebSearch `"typescript chunker" tiktoken 2026 OR "llamaindex splitter" OR "chonkie ts"` (3 query variants if 0 hits: por nome, por feature "recursive text splitter typescript", por "rag chunking library node") | WebFetch registry.npmjs.org/{pkg}/latest + GitHub README. NÃO ler blog > 18mo. Snapshot cada URL | Tabela: lib → version → license → deps → maintainers → tiktoken support → heading support → Rule 9 verdict (ADOPT/REJECT/DEFER + rationale snapshot-cited). Esperado CONFIRM "implementação própria" — mas snapshots documentam por que |
| Q8 | **Rule 9 — TS tokenizer libs:** Confirmar `tiktoken` (CLAUDE.md travado) — qual a impl real? Native binding vs wasm? Compatibility Node 20? Alternativas (`js-tiktoken`, `gpt-tokenizer`, `@dqbd/tiktoken`)? | prior_art | github.com/openai/tiktoken (Python upstream) + github.com/dqbd/tiktoken (TS bindings) + npmjs.com/package/{tiktoken,js-tiktoken,gpt-tokenizer} | WebSearch `tiktoken typescript "node 20" 2026 OR "wasm vs native" tokenizer` (3 variants se 0 hits) | WebFetch registry.npmjs.org/{pkg}/latest + GitHub README. Snapshot mandatório | Tabela: lib → version → license → deps → engines.node → wasm/native → tokenizer model support (cl100k_base, o200k_base, etc.) → Rule 9 verdict (CONFIRM `tiktoken` vs alternative). Caveat: se native binding quebra Node 20 ou tem build complexity, flag escalation para CLAUDE.md tiktoken trava |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered (1 Q) |
| Dependencies | Q2, Q3 | Covered (2 Qs — r2r Python + supavec TS) |
| Tools | Q4 | Covered (1 Q) |
| Techniques | Q5, Q6 | Covered (2 Qs — recursive + heading-aware) |
| Prior art | Q7, Q8 | Covered (2 Qs — chunker libs + tokenizer libs) |

**Coverage: 5/5 corners covered (100%)** — distribuição 1-2-1-2-2 (total 8 questions, max 2 per corner, min 1 per corner — todos OK dentro budget 5-10).

> Nota M2: checker `check_research_coverage.py` atual valida 4 canonical corners (tests/deps/tools/techniques). A 5ª (prior_art) é forward-compatible com cycle-discover v1.1 e NÃO causa cap. D3 documenta a escolha de não deferir.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Antes de responder Qx | Path `.claude/knowledge-base/references/{r2r,supavec}/{...}` declarado em Fase A existe (`Path.exists()`) | Marca Qx BLOCKED "path not found"; segue |
| Antes de responder Q7/Q8 (prior_art) | Domínio da URL alvo está no `.claude/rules/discover-web-allowlist.txt` (npmjs/registry/github já presentes; novos adicionados JIT com rationale citando `r1-2-chunkers` + data) | Sem adição → BLOCKED "domain not allowlisted" |
| Per-question Fase A budget | Fase A ≥ 1 hotspot OR 3 query variants tentadas | Após 3 retries vazios → BLOCKED "Fase A exhausted" |
| Per-prior_art WebSearch budget | WebSearch ≥ 1 candidato OR 3 query variants | Após 3 retries vazios → BLOCKED "WebSearch exhausted" |
| Por URL citada | Snapshot escrito em `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/{sha256}.md` na MESMA iteração da citação (hash sobre `{url}\n---\n{content}`) | Sem snapshot → cap 49 por `snapshot_missing_or_corrupt`; executor regenera |
| Após responder Qx | Seção do blueprint sob Qx tem ≥ 1 citação (path local OU URL com snapshot) | Re-iterar Qx (1 retry max) |
| Por Q1 (tests) — EC-3 R1.1 lesson | Se r2r tests mockam tokenizer (não exercitam token count real), registrar observação como evidência. NÃO marcar BLOCKED | Observação registrada; siga |
| Por Q6 (MD heading walker) — load-bearing | Blueprint section deve explicitamente registrar diff entre "r2r reparseia raw MD" vs "LoopScaleRag pode consumir LoadedChunk.meta.headingPath" — esse contraste É a entrega de valor de Q6 | Sem o contraste → re-iterar Q6 (1 retry max) |
| Por Q7/Q8 (prior_art) | Veredict Rule 9 registrado: `ADOPT v{X.Y.Z}` OR `REJECT (rationale)` OR `DEFER (revisit date)` OR `CONFIRM (existing lock)` para Q8 tiktoken | Sem veredict → cap 49 por `rule9_verdict_missing`; executor adiciona |
| Mid-loop sanity | Total citações ≥ 1 por 200 palavras de prosa do blueprint | Adicionar citações em parágrafos sub-citados (1 retry max) |
| Per-project time budget | r2r 3h | supavec 1h | web 2h NÃO esgotado | Quando esgota → BLOCKED "budget exhausted"; avança |
| Antes de emitir `<promise>BLUEPRINT_COMPLETE</promise>` | 5/5 corners do blueprint têm seção populada AND cross-cutting r2r-vs-supavec table tem ≥ 5 linhas | Recusa promise; continua iterando |
| **Cross-reference R1.1 anchor (mandatory)** | Blueprint cita pelo menos uma vez: (a) `LoadedChunk.meta.headingPath` shape do R1.1 + (b) `Chunk` schema do R0.1 — confirmando upstream/downstream contracts | Sem citação → re-iterar (1 retry max) |

## Acceptance Criteria

- [ ] Todas as 8 research questions respondidas OR explicitamente BLOCKED com razão honesta
- [ ] 5/5 corners (tests/deps/tools/techniques/prior_art) com seção populada no blueprint
- [ ] Toda citação `.claude/knowledge-base/references/` aponta para path existente
- [ ] Toda URL tem snapshot em `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/{sha256}.md`
- [ ] Todo domínio web citado consta em `.claude/rules/discover-web-allowlist.txt`
- [ ] Q7 + Q8 registram veredict Rule 9 explícito
- [ ] Pelo menos 2 ADRs no blueprint sintetizam decisões: (a) interface `Chunker` shape + (b) heading-aware chunker leverages LoadedChunk.meta.headingPath vs reparse
- [ ] Tabela comparativa side-by-side r2r vs supavec populada com 5+ linhas
- [ ] Time budget respeitado por projeto (r2r 3h | supavec 1h | web 2h)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint salvo em `.claude/knowledge-base/discoveries/blueprints/r1-2-chunkers-blueprint.md`

## Global Definition of Done

- [ ] Fases completadas: `/discover-plan` → `/discover-edge-cases` → `/discover-plan-confidence` → `/discover-execute` → `/discover-confidence` → (se necessário) `/discover-improve` → re-score
- [ ] Veredict final `/discover-confidence` registrado no header do blueprint
- [ ] Zero fabricated citations (path local NÃO existe OR URL sem snapshot OR hash mismatch)
- [ ] Coverage Matrix 100% (5/5 corners ativos)
- [ ] ADRs do blueprint referenciam pelo menos um princípio:
  - **Inquebrável Rule 9** (Não Reinvente a Roda) — load-bearing para Q7/Q8
  - **Inquebrável Rule 11** (YAGNI) — não criar 6 chunkers no MVP só porque r2r tem
  - **Inquebrável Rule 13.5** (DIP) — interface única `Chunker` desacoplada de impl concreta
  - `.claude/rules/architecture.md` (DIP boundary check)
  - `.claude/rules/testing.md` (TDD pyramid + fixtures)
  - **CLAUDE.md § Componentes do pipeline** (Tokenizer `tiktoken` + Chunking implementação própria — travas locais)
