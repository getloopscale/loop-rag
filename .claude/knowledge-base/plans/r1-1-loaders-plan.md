# Plan: R1.1 — Multi-format Loaders (PDF + MD + TXT + HTML)

<!-- INTEGRATION-TESTS-GRANDFATHER: created 2026-06-02 before the contracts-and-integration-tests-golden-rule (effective 2026-06-03). R1.1 shipped 25 integration tests in tests/integration/loaders/ and added the @usetheo/rag/loaders subpath; the surface was declared inside individual tasks (T1.1-T1.4, T2.2, T3.1) rather than in a top-level section. Future plans must comply with the formal ## Integration Tests section. -->

> **Version 1.1** — Materializa R1.1 do roadmap macro de CLAUDE.md, consumindo o blueprint `r1-1-loaders` (verdict SHIPPABLE_WITH_CAVEATS, 89.0). Cria 4 loaders (`UnpdfLoader`, `RemarkMdLoader`, `RehypeHtmlLoader`, `TxtLoader`) por trás de uma interface única `Loader<TIn>`, produzindo `AsyncIterable<LoadedChunk>`. Satisfaz gate observável `loaded_chunks_count >= 1` por loader contra fixture em `tests/integration/loaders/fixtures/`.
>
> **v1.1 (2026-06-02):** absorveu 5 MUST FIX + 3 SHOULD TEST + 3 DOCUMENT do edge-case report (`.../reviews/r1-1-loaders-edge-cases-plan-2026-06-02.md`) e adicionou `## Dependencies` section formal por exigência do deps-audit v2 (`.../audits/r1-1-loaders-deps-audit-2026-06-02.md`). Diff principal: helper ESM `_helpers/fixtures.ts` (EC-1); `.gitattributes` para preservar bytes de fixture (EC-2); script wrapper `scripts/dogfood-loaded-chunks.sh` para extração da métrica (EC-4 + EC-5); 2 fixtures PDF edge (`encrypted.pdf`, `whitespace-page-1.pdf`); 3 tests SHOULD TEST adicionados (EC-6/EC-7/EC-8); 3 notas DOCUMENT inline (EC-9/EC-10/EC-11). **EC-3 do edge-case report (pdfjs-dist transitive pull) REVERTIDO como falso positivo** — deps-audit v2 verificou `unpdf 1.6.2` peerDependencies = `{@napi-rs/canvas optional}` apenas; plano NÃO adiciona pin `pdfjs-dist` ao manifest.

## Goal

> "Enable consumers of `@usetheo/rag` to load PDF, Markdown, HTML, and plain-text documents through a typed `Loader<TIn>` interface, measured by `loaded_chunks_count >= 4` across `npm run test:integration -- tests/integration/loaders/` (≥ 1 chunk asserted per loader against its happy-path fixture)."

Verbo de ação: `enable`. Métrica observável: `loaded_chunks_count` (contagem agregada de chunks emitidos pelos 4 loaders em integration tests). Threshold operacional: `>= 4` (1 por loader). Caso explícito de cada loader é asserted individualmente — falhar qualquer um derruba a contagem agregada.

## Dogfood Evolution

- **metric_name**: `loaded_chunks_count`
- **target_value**: `>= 4`
- **validation_command**: `bash scripts/dogfood-loaded-chunks.sh` (v1.1 — substituiu o npm run direto; ver EC-4 + EC-5 absorvidos em T0.4 abaixo)
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json`
- **severity**: blocking

Notas:
- O script wrapper (criado em T0.4) é responsável por: (a) `mkdir -p` do diretório evidence (EC-4); (b) rodar `npm run test:integration -- tests/integration/loaders/ --reporter=json --outputFile=<tmp>`; (c) extrair via `jq` a contagem de tests com título `loads {format} fixture into >= 1 chunks` que passaram; (d) emitir JSON canônico `{"metric_name": "loaded_chunks_count", "value": N}` em `evidence_path`. Isso resolve a ambiguidade do prior plan v1.0: Vitest JSON não expõe `loaded_chunks_count` nativamente; o wrapper torna a métrica extraível por `/dogfood-validate`.
- Convenção de naming dos tests happy-path: cada loader test DEVE usar título `loads {format} fixture into >= 1 chunks`. Essa convenção fica documentada em T1.1-T1.4 TDD checklists (já consistente).
- 4 loaders × 1 happy-path fixture cada × asserção `chunks.length >= 1` = `loaded_chunks_count = 4` (mínimo). Edge-case fixtures (Phase 2) elevam o count mas não são exigidos pelo gate.
- `severity: blocking` — gate refuses `/review` se qualquer loader falha. Justificativa: R1.1 é load-bearing para todo o pipeline downstream (R1.2 chunkers, R1.5 pipeline orchestrator); um loader silenciosamente quebrado contamina chunks/embeddings/answers.

## Context

**Estado atual:**
- Fase 0 (Foundation) entregue: `src/core/` com 8 módulos Zod (`_shared, collection, document, chunk, retrieval, webhook, element, answer`); `src/vectorstore/` com schema Drizzle + HNSW; 53 integration tests verdes contra `ankane/pgvector:v0.5.1`.
- `src/loaders/` **não existe** ainda. CLAUDE.md § Roadmap macro declara R1.1 como Planned com gate `loaded_chunks_count >= 1` por loader contra fixture em `tests/integration/loaders/fixtures/`.
- Decisões travadas em CLAUDE.md: PDF → `unpdf`; MD/TXT/HTML eram **pergunta em aberto #3** ("Loaders além de PDF").

**Evidência discover:**
- Blueprint completo em `.claude/knowledge-base/discoveries/blueprints/r1-1-loaders-blueprint.md` (verdict SHIPPABLE_WITH_CAVEATS, 89.0).
- 9 perguntas respondidas com 20 citações locais (`r2r` Python, `supavec` TypeScript) + 11 snapshots URL (npm registry).
- Q7/Q8/Q9 (Rule 9 evaluation) trazem **CONFIRM `unpdf`** + **ADOPT `remark`** + **ADOPT `rehype`** com versões pinadas.
- Q1+Q4 mostram que **nem r2r nem supavec** têm padrão de fixture-based parser test — TheoRag pioneer.
- Q5+Q6 mostram que `OCRPDFParser` r2r viola seu próprio contrato (yield `dict` em vez de `str`) → reforço para LOCK do output type no TS.

**Subpath exports atuais** (de `package.json`): `@usetheo/rag` (default) + 9 subpaths `./contract/*`. Plano adiciona `./loaders` (subpath público para consumidores) sem expor sub-módulos internos.

**Arquitetura:** layout flat per CLAUDE.md (não DIP-layered apesar de `architecture.md` declarar TODO). Atual: `src/core/`, `src/vectorstore/`. Adicionar: `src/loaders/` no mesmo nível.

**Test infra:** já tem 3 configs Vitest (`contract` default + `integration` + `e2e`); `tests/integration/_helpers/` (`db.ts`, `env.ts`, `factories.ts`, `stub-embedder.ts`); pattern `describeIntegration` + `setupCleanDb`. **Loaders NÃO precisam de Postgres** — são puros (in → AsyncIterable). Logo, podem rodar em `vitest.contract.config.ts` (rápido) OU `vitest.integration.config.ts` (declaratively integration por causa do file I/O); D5 abaixo decide.

**ESM caveat (EC-1 absorvido):** `package.json` declara `"type": "module"` — `__dirname` e `__filename` NÃO existem nativamente. Test code MUST usar `fileURLToPath(import.meta.url)` (ou helper `_helpers/fixtures.ts` criado em T0.3) para resolver paths de fixture.

## Dependencies

> Seção formal exigida por `deps-audit-golden-rule.md`. Informação cruza com T0.2 (Foundation — adicionar deps ao manifest) e ADR D3 (verdicts Rule 9). Verificada via `/deps-audit r1-1-loaders` (audit v2 — `.../audits/r1-1-loaders-deps-audit-2026-06-02.md`).

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `@paralleldrive/cuid2` | `^2.3.1` | npm | ID prefix factory (R0.1 ADR D2). Não tocado pelo plano R1.1. |
| `drizzle-orm` | `^0.45.0` | npm | DB layer + schema (R0.2). Não tocado. |
| `pg` | `^8.13.0` | npm | Postgres driver consumido pelo drizzle-orm + integration tests harness. Não tocado. |
| `zod` | `^3.25.0` | npm | Schemas de contract layer (R0.1). Não tocado. **Caveat:** zod 4.x disponível mas major bump fora de escopo R1.1. |

### New — to be introduced (R1.1)

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| `unpdf` | `~1.6.2` | npm | Blueprint Q9 verdicts: **REJECT** `pdfjs-dist@6` direto (`engines.node >=22.13` quebra floor Node 20 do TheoRag); **DEFER** `pdf-parse 2.4.5` (1 maintainer + pina pdfjs 5.4 older); **REJECT** `pdf2json 4.0.3` (heavy JSON output, overhead injustificado). | Único candidato compat Node ≥20 + ESM + runtime-agnostic + MIT. Pinear strict `~1.6.2` (NÃO `^`) — defesa contra unpdf 2.x mudar estratégia (e.g., passar a externalizar `pdfjs-dist`). EC-3 do edge-case report (transitive pdfjs-dist@6) **REVERTIDO** via deps-audit v2 — `unpdf 1.6.2.peerDependencies` = `{@napi-rs/canvas optional}` apenas; sem pull de pdfjs-dist. |
| `remark` | `^15.0.1` | npm | Blueprint Q7 verdicts: **REJECT** `markdown-it 14.2.0` (6 deps externas + 1 maintainer + token-stream architecture dificulta extração estruturada); **DEFER** `marked 18.0.4` (zero deps mas perde estrutura semântica). | AST `mdast` permite preservar headings como metadata — load-bearing para R3.1 (Answer API com citations). Maintainers: 2 (collective unifiedjs). |
| `remark-parse` | `^11.0.0` | npm | Parte do collective unifiedjs (Q7 ADOPT). Sem candidato concorrente direto que seja o parser puro do remark. | Parser direto chamado por `unified().use(remarkParse).parse(text)`. Declarado explícito mesmo sendo dep transitiva do `remark` para garantir resolução estável. |
| `unified` | `^11.0.0` | npm | Composition primitive sem concorrente direto (orquestra remark + rehype). | Engine shared para Q7 + Q8 verdicts — 1 instalação serve 2 loaders. |
| `rehype` | `^13.0.2` | npm | Blueprint Q8 verdicts: **ADOPT-ALTERNATIVE** `cheerio 1.2.0` (11 deps total — funciona mas heavier); **REJECT** `parse5 8.0.1` (low-level demais para uso text-extraction); **DEFER** `node-html-parser 7.1.0` (1 maintainer — bus factor risk). | Arch consistency com `remark` (mesma collective unifiedjs) — reusa `unified()` pipeline. Maintainers: 3. |
| `rehype-parse` | `^9.0.0` | npm | Parte do collective unifiedjs (Q8 ADOPT). | Parser direto chamado por `unified().use(rehypeParse).parse(html)`. Mesma justificativa de declaração explícita do `remark-parse`. |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | — | R1.1 não remove nenhuma dep existente. |

### Pre-existing CVEs (audit context)

Chain `drizzle-kit ^0.31.0 → @esbuild-kit/* → esbuild ≤ 0.24.2` carrega GHSA-67mh-4wv8-2f99 (CVSS 5.3 MEDIUM, dev-server-request-leak). Status: **allowlisted** em `.claude/rules/deps-audit-allowlist.txt` com sunset 2026-08-23 (4 entries: esbuild, @esbuild-kit/core-utils, @esbuild-kit/esm-loader, drizzle-kit). Per golden rule: downgrade para LOW por allowlist-active. Plano R1.1 NÃO modifica essa cadeia — orthogonal ao escopo. Cleanup futuro via slice `deps-cleanup-2026-q3` (TBD).

## Objective

- [ ] Sub-goal 1 — Interface `Loader<TIn>` + tipo `LoadedChunk` + erro de domínio `LoaderError` definidos em `src/loaders/types.ts`
- [ ] Sub-goal 2 — `TxtLoader` (stdlib `Buffer.toString('utf-8')`) implementado e testado
- [ ] Sub-goal 3 — `UnpdfLoader` (`unpdf`) implementado e testado
- [ ] Sub-goal 4 — `RemarkMdLoader` (`remark` + `unified`) implementado e testado
- [ ] Sub-goal 5 — `RehypeHtmlLoader` (`rehype` + `unified`) implementado e testado
- [ ] Sub-goal 6 — Fixtures físicas commitadas: 1 happy + 1+ edge-case por formato (10 arquivos: 4 happy + 6 edge, < 1MB total)
- [ ] Sub-goal 7 — Subpath export `./loaders` adicionado em `package.json`; `src/loaders/index.ts` barrel exporta tipos + factory functions
- [ ] Sub-goal 8 — `loaded_chunks_count >= 4` observado via `bash scripts/dogfood-loaded-chunks.sh` (Dogfood Evolution gate — v1.1 absorveu EC-4 + EC-5)

## ADRs

### D1 — Interface única `Loader<TIn>` (não-ABC), shape mínima

**Decision:** Definir `interface Loader<TIn = string | Buffer> { load(input: TIn, opts?: LoadOptions): AsyncIterable<LoadedChunk>; }` em `src/loaders/types.ts`. Cada impl é uma **classe** ou **factory function** que implementa essa interface. **Nenhuma abstract class.**

**Rationale:** Blueprint Q5 evidencia que mesmo formato (PDF) tem 4 impls com perfis de DI diferentes em r2r (`OCRPDFParser` exige `ocr_provider` extra; `BasicPDFParser` não). Pré-construir ABC com construtor comum acopla loaders simples a deps que não usam → viola SRP. Por isso TheoRag adota **interface** (não abstract class). Inquebrável Rule 13.5 (DIP — `core/` depende de abstração, não de impl concreta); Rule 11 (YAGNI — defendemos da tentação OOP de criar `AbstractLoader extends...`); Rule 9 (precedente Python validado em r2r AsyncParser[T] com 35 subclasses produtivas).

**Alternatives considered:**
- A1 — 4 funções soltas (`loadPdf`, `loadMarkdown`, ...). Rejeitado: R3.1 (Answer API) precisa registrar source por chunk; tipar via interface evita 4 conditionals downstream.
- A2 — Abstract class com construtor comum. Rejeitado pelo motivo SRP (DI heterogêneo em r2r).
- A3 — Plugin registry `LoaderRegistry.register(mimetype, factory)`. Rejeitado: YAGNI no MVP (4 formatos hardcoded resolvem); facilmente extraível depois.

**Consequences:**
- Testes unitários por loader sem mock de superclasse.
- Cada loader evolui independentemente (PDF pode ganhar 2ª impl `OcrPdfLoader` sem refatorar os outros).
- Plugin registry/discovery adiado até 2+ impls do mesmo formato emergirem (Rule 11 YAGNI).
- O contrato da interface LOCK do output type (`AsyncIterable<LoadedChunk>`) — TypeScript force-check protege contra drift como o bug do r2r `OCRPDFParser` (cita `r2r/py/core/parsers/media/pdf_parser.py:62-66`).

### D2 — Output shape: `AsyncIterable<LoadedChunk>` com metadata por chunk

**Decision:** Loaders produzem `AsyncIterable<LoadedChunk>`. `LoadedChunk = { text: string; meta: LoadedChunkMeta }` com `LoadedChunkMeta = { sourceUri: string; pageNumber?: number; headingPath?: string[]; chunkIndex: number }`.

**Rationale:** Blueprint Q6 mostra trade-off entre streaming (r2r AsyncGenerator) e collection (supavec Document[]):
- Para PDFs grandes (100+ páginas): streaming evita OOM.
- Para MD/TXT pequenos: streaming é overhead trivial (`async function*` com 1 yield).
- R3.1 exige metadata por chunk para citations → `string` puro é descartado.
- `AsyncIterable` é o TS-idiom natural (`for await of`); consumer materializa via array.from quando quer.
- TypeScript discriminated union previne o bug `OCRPDFParser` (yield `dict` em vez de `str` violando contract).

**Alternatives considered:**
- A1 — `Promise<string>`. Rejeitado: descarta metadata para R3.1.
- A2 — `Promise<LoadedChunk[]>`. Rejeitado: força full in-memory materialization; pior para PDFs grandes.
- A3 — `Promise<{ chunks: LoadedChunk[]; meta: DocumentMeta }>`. Rejeitado: redundância — document-level meta vive em `src/core/document/` (R0.1 entregue).

**Consequences:**
- Cada loader implementa via `async function*` (TS native generator).
- Gate `loaded_chunks_count >= 1` por loader = `for await (const c of loader.load(buf)) count++; expect(count).toBeGreaterThanOrEqual(1)`.
- Chunker downstream (R1.2) consome via `for await of loader.load(buffer)` natural.

### D3 — Stack de libs por formato (síntese dos verdicts Rule 9 do blueprint)

**Decision:**

| Formato | Lib (versão pinada) | Licença |
|---|---|---|
| PDF | `unpdf` `~1.6.2` (pinear strict, NÃO `^`) | MIT |
| MD | `remark` `^15.0.1` + `remark-parse` `^11.0.0` + `unified` `^11.0.0` | MIT |
| HTML | `rehype` `^13.0.2` + `rehype-parse` `^9.0.0` (reusa `unified`) | MIT |
| TXT | stdlib `Buffer.toString('utf-8')` | n/a |

Total: **6 novas deps prod** em `package.json`.

**Rationale (verdicts Rule 9 do blueprint):**
- `unpdf` CONFIRMED (Q9) — único candidato compat Node ≥20 (stack lock CLAUDE.md) + ESM + runtime-agnostic + MIT. `pdfjs-dist` direto 6.x exige Node ≥22.13 (BLOQUEADOR). `pdf-parse` (rota supavec) tem 1 maintainer + pina pdfjs 5.4 (older).
- `remark` ADOPTED (Q7) — AST `mdast` permite preservar headings como metadata (crítico R3.1). Trade-off vs `marked` (DEFER fallback) e `markdown-it` (REJECT — 6 deps externas + 1 maintainer + token-stream architecture).
- `rehype` ADOPTED (Q8) — arch consistency com `remark` (mesma collective `unifiedjs`); reusa `unified()` pipeline. Trade-off vs `cheerio` (ADOPT-ALTERNATIVE — 11 deps), `parse5` (REJECT — low-level), `node-html-parser` (DEFER — 1 maintainer).
- TXT raw — YAGNI sobre `chardet`/auto-encoding-detection; UTF-8 default cobre 99%; opt-in se reportado.

**Por que pinear `unpdf` strict `~1.6`** (e NÃO `^1.6`): blueprint Q9 caveat — `unpdf` não declara `engines.node`. Se `unpdf 2.x` bumpar `pdfjs-dist` para 6.x (que exige Node 22.13), `^1.6` ranges quebraria silenciosamente o floor Node 20 do TheoRag. `~1.6` permite só patch bumps.

**Alternatives considered:** ver Q7/Q8/Q9 do blueprint.

**Consequences:**
- 6 deps prod novas (todas MIT) + ~10 deps transitivas controladas (collective unifiedjs).
- `engines.node` permanece `>=20.0.0` (já declarado em `package.json`).
- Bundle size aumentaria (~2-3MB unpacked); aceitável para infra lib.

### D4 — Fixtures físicas commitadas (TheoRag pioneer-pattern)

**Decision:** Commit 2 fixtures por formato em `tests/integration/loaders/fixtures/{pdf,md,html,txt}/`: 1 happy-path + 1 edge-case. Tamanho total < 1MB. README documenta o que cada fixture exercita.

**Rationale:** Blueprint Q1+Q4 mostram que NEM r2r NEM supavec têm padrão imitável — r2r passa `raw_text="..."` hardcoded (bypass parsers); supavec não tem tests em `packages/api/src/`. Inquebrável Rule 7: testes só funcionam se exercitarem comportamento real → fixtures físicas obrigatórias.

**Alternatives considered:**
- A1 — Geradores programáticos via seed. Rejeitado para MVP: overhead de manutenção; fixtures físicas são auditáveis no PR review. Reservar para R1.2 chunkers onde variação importa mais.
- A2 — Fixtures download em CI. Rejeitado: dependência de rede; YAGNI.
- A3 — Imitar r2r passando raw_text hardcoded. Rejeitado: bypassa parsers — quebra o gate `loaded_chunks_count`.

**Consequences:**
- Adicionar 8 arquivos (~100KB max cada) ao repo.
- `tests/integration/loaders/fixtures/README.md` documenta cada fixture (qual edge case).
- Gate CI: `git diff --stat tests/integration/loaders/fixtures/` em PRs alerta sobre mudanças não-intencionais.

### D5 — Tests rodam em `vitest.integration.config.ts` (não contract)

**Decision:** Tests de loader vivem em `tests/integration/loaders/` (não `src/loaders/__tests__/`). Rodam via `npm run test:integration`.

**Rationale:** Loaders fazem **file I/O** (lêem fixtures físicas). Contract tests existentes (`vitest.contract.config.ts` com glob `src/**/__tests__/**/*.test.ts` + `tests/unit/**/*.test.ts`) são para **lógica pura sem I/O** — loaders quebrariam essa convenção. `vitest.integration.config.ts` já tem `testTimeout: 30_000`, `fileParallelism: false`, e a infra `_helpers/` consolidada — loaders herdam isso.

**Trade-off:** Loaders NÃO precisam de Postgres (não usam `_helpers/db.ts`), mas a infra de integration tests é mais alinhada com I/O. Aceito o overhead de rodar via `test:integration` vs contract para preservar coerência do que cada config exercita.

**Alternatives considered:**
- A1 — Rodar em `vitest.contract.config.ts` adicionando `tests/integration/loaders/**` ao glob. Rejeitado: poluí o config (contract não deveria fazer I/O).
- A2 — Criar `vitest.loaders.config.ts` dedicado. Rejeitado: YAGNI (Rule 11) — mais um config para manter.

**Consequences:**
- Devs rodam `npm run test:integration` em loop ao desenvolver loaders.
- `vitest.integration.config.ts` permanece intacto (glob `tests/integration/**/*.test.ts` já cobre).
- Dogfood Evolution `validation_command` aponta para esse mesmo path.

### D6 — Subpath export `./loaders` público; sub-módulos internos não-exportados

**Decision:** Adicionar a `package.json#exports`:
```json
"./loaders": {
  "types": "./src/loaders/index.ts",
  "default": "./src/loaders/index.ts"
}
```
`src/loaders/index.ts` barrel exporta: `Loader`, `LoadedChunk`, `LoadedChunkMeta`, `LoaderError`, `createTxtLoader()`, `createUnpdfLoader()`, `createRemarkMdLoader()`, `createRehypeHtmlLoader()`. Não exporta tipos internos (helpers de Buffer, walkers AST, etc).

**Rationale:** Inquebrável Rule 13.5 (DIP — fronteira clara). Consumidores precisam de UM ponto de entrada estável; impls internas podem refatorar sem breaking change. Mantém `package.json#files` rule (`"!src/**/__tests__/**"`).

**Alternatives considered:**
- A1 — Expor cada loader em subpath separado (`./loaders/pdf`, `./loaders/md`, ...). Rejeitado: YAGNI; consumer típico precisa de 1+ loaders, importa do barrel. Se vier necessidade (bundle splitting), extrair depois.
- A2 — Não criar subpath; expor via `@usetheo/rag` root. Rejeitado: contract layer já consome o root (`exports['.']`); misturar contract com infra de loaders polui a API.

**Consequences:**
- Consumidor faz `import { createUnpdfLoader, Loader } from '@usetheo/rag/loaders'`.
- Refatorações internas (renomear `src/loaders/unpdf.ts` → `unpdf-loader.ts`) não quebram consumers.
- TypeScript types resolvem via subpath; mesmo arquivo serve `types` e `default` (não há build artifact separado — alinhado com pattern dos 9 subpaths existentes `./contract/*`).

## Dependency Graph

```
Phase 0 (Foundation):
  T0.1 types.ts ──┬─► all of Phase 1
                  │
  T0.2 deps ──────┤
  T0.3 fixtures+helper+gitattributes+evidence-dir (EC-1, EC-2, EC-4)
  T0.4 dogfood wrapper script (EC-5) ──► used by Final Phase Dogfood gate
                  │
                  ▼
Phase 1 (parallel — 4 loaders, all depend on T0.1 + relevant deps from T0.2):
  T1.1 TxtLoader
  T1.2 UnpdfLoader (+ EC-6/EC-7 `it.todo` placeholders until T2.1)
  T1.3 RemarkMdLoader
  T1.4 RehypeHtmlLoader
                  │
                  ▼
Phase 2 (edge-case fixtures + integration tests):
  T2.1 add 6 edge fixtures (4 original + 2 PDF for EC-6/EC-7)
  T2.2 add edge tests (4 original + EC-6 + EC-7 + EC-8 fixture size guard)
                  │
                  ▼
Phase 3 (wire-up + CHANGELOG):
  T3.1 barrel + subpath export
  T3.2 CHANGELOG entry (EC-11 marker `(R1.1)`)
                  │
                  ▼
Final Phase: Integration Validation
  npm test + npm run test:integration + typecheck + lint
  + Dogfood gate: bash scripts/dogfood-loaded-chunks.sh → value: 4
```

**Paralelização:** Phase 0 tasks T0.1-T0.4 podem rodar em paralelo entre si APÓS T0.2 (deps install). T0.1 (types) é blocking para Phase 1 inteira; T0.3 (fixtures) é blocking para tests da Phase 1; T0.4 (script) é independente, só impacta Final Phase. Phase 1 tasks T1.1-T1.4 paralelizam após T0.1 + T0.2 + T0.3. Phase 2 + Phase 3 são sequenciais.

---

## Phase 0: Foundation

**Objective:** Estabelecer a base — interface, tipos, deps, subpath, scaffolding de fixtures — para que Phase 1 (loaders) possa paralelizar.

### T0.1 — Definir `Loader<TIn>` + `LoadedChunk` + `LoaderError`

#### Objective
Criar `src/loaders/types.ts` com a interface única do D1, o tipo de chunk do D2, e a classe de erro de domínio fail-fast.

#### Evidence
Blueprint D1+D2; blueprint Q5 enumera 35 subclasses `AsyncParser[T]` em r2r (precedente para "interface única, N impls"). Inquebrável Rule 8 (Error Handling — fail-fast com erro tipado).

#### Files to edit
```
src/loaders/types.ts — (NEW) interface Loader + LoadedChunk + LoaderError
src/loaders/__tests__/types.test.ts — (NEW) tests do contract (type-level + runtime)
```

#### Deep file dependency analysis
- `src/loaders/types.ts` (NEW): origem das definições. Será importado por: (a) cada `src/loaders/{txt,unpdf,remark-md,rehype-html}-loader.ts` na Phase 1; (b) `src/loaders/index.ts` (barrel) na Phase 3.
- `src/loaders/__tests__/types.test.ts` (NEW): exercita o LoaderError + type-level assertions (via `expectTypeOf` do Vitest). Roda em `vitest.contract.config.ts` (glob `src/**/__tests__/**/*.test.ts` cobre).

#### Deep Dives

**Data structures:**

```ts
// src/loaders/types.ts
export interface LoadedChunkMeta {
  sourceUri: string;          // URI da fonte (e.g., "file:///tmp/doc.pdf", "memory://buffer")
  chunkIndex: number;          // ordem do chunk no fluxo do loader (0-based, monotonic)
  pageNumber?: number;         // page number (PDF; opcional para outros)
  headingPath?: string[];      // path semântico (MD/HTML: ["H1 title", "H2 section"])
}

export interface LoadedChunk {
  text: string;                // texto extraído (sempre não-vazio se loader emite)
  meta: LoadedChunkMeta;
}

export interface LoadOptions {
  sourceUri?: string;          // override do sourceUri default
}

export interface Loader<TIn = Buffer> {
  load(input: TIn, opts?: LoadOptions): AsyncIterable<LoadedChunk>;
}

export class LoaderError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'LoaderError';
  }
}
```

**Invariants:**
- `LoadedChunk.text` é sempre uma string não-vazia (loaders skipam chunks vazios).
- `LoadedChunkMeta.chunkIndex` começa em 0, incrementa por chunk no fluxo (cada loader controla seu próprio counter).
- `LoadedChunkMeta.sourceUri` nunca é string vazia. Default: `"memory://buffer"` quando `opts.sourceUri` ausente.
- `LoaderError` NUNCA é lançado durante o yield — só em `.load()` pre-yield (validação de input) ou via `throw` dentro do `async function*` (que vira rejection da iteration).

**Edge cases:**
- Input `Buffer.alloc(0)` (zero bytes): cada impl decide (TXT → 0 chunks; PDF → `LoaderError`; MD/HTML → 0 chunks). Documentar por loader.
- `opts.sourceUri = ''`: rejeitar com `LoaderError('sourceUri must be non-empty when provided')`.

#### Tasks
1. Criar `src/loaders/` dir.
2. Criar `src/loaders/types.ts` com as definições acima.
3. Criar `src/loaders/__tests__/types.test.ts` com tests de runtime do `LoaderError` (construtor preserva message + cause + context).
4. Adicionar `src/loaders/__tests__/types.test-d.ts` com type-level assertions (`expectTypeOf<Loader<Buffer>['load']>().parameters.toEqualTypeOf<[Buffer, LoadOptions?]>()`).
5. Rodar `npm test` — todos verdes.
6. Rodar `npm run typecheck` — zero errors.

#### TDD
```
RED:     LoaderError preserves message, cause, and context — fails because LoaderError class doesn't exist
RED:     LoaderError without cause/context has those fields undefined
RED:     type-level: Loader<Buffer>.load returns AsyncIterable<LoadedChunk> — type assertion fails before types exist
GREEN:   Implement interface Loader, types LoadedChunk/LoadedChunkMeta/LoadOptions, class LoaderError per D1+D2
REFACTOR: None expected (40-60 LoC total)
VERIFY:  npm test -- src/loaders/__tests__/types.test.ts && npm run typecheck
```

#### Acceptance Criteria
- [ ] `src/loaders/types.ts` exporta `Loader`, `LoadedChunk`, `LoadedChunkMeta`, `LoadOptions`, `LoaderError`
- [ ] `LoaderError` instance preserva `.message`, `.cause`, `.context`, `.name === 'LoaderError'`
- [ ] Type-level: `Loader<Buffer>['load']` retorna `AsyncIterable<LoadedChunk>`
- [ ] Pass: complexity — `src/loaders/types.ts` cyclomatic ≤ 5 (só class constructor)
- [ ] Pass: lint — zero warnings (`npm run lint`)
- [ ] Pass: size — `src/loaders/types.ts` ≤ 100 lines (longe do budget 500)

#### DoD
- [ ] Tests verdes (`npm test`)
- [ ] Typecheck zero erros (`npm run typecheck`)
- [ ] Lint zero warnings

---

### T0.2 — Adicionar deps `unpdf`, `remark`, `remark-parse`, `unified`, `rehype`, `rehype-parse` ao `package.json` (D3)

#### Objective
Materializar a Rule 9 evaluation do blueprint em `package.json`: 6 deps prod + version pins corretos.

#### Evidence
Blueprint Q7/Q8/Q9 com verdicts CONFIRM/ADOPT explícitos; D3 deste plano. **Caveat:** `unpdf` deve ser pinado `~1.6` strict (não `^1.6`) per blueprint Q9.

#### Files to edit
```
package.json — adicionar 6 deps na seção "dependencies"
package-lock.json — atualizar (gerado por npm install)
```

#### Deep file dependency analysis
- `package.json`: arquivo de raiz; nenhum outro arquivo no repo o importa diretamente. `npm install` regenerá `node_modules/` + `package-lock.json`.
- Após T0.2, `tsconfig.json` resolve os tipos das libs (todas vêm com `.d.ts` próprios; nenhum `@types/*` adicional necessário).

#### Deep Dives

**Deps a adicionar** (na seção `dependencies` em ordem alfabética para minimizar conflitos de merge):

```json
{
  "dependencies": {
    "@paralleldrive/cuid2": "^2.3.1",
    "drizzle-orm": "^0.45.0",
    "pg": "^8.13.0",
    "rehype": "^13.0.2",
    "rehype-parse": "^9.0.0",
    "remark": "^15.0.1",
    "remark-parse": "^11.0.0",
    "unified": "^11.0.0",
    "unpdf": "~1.6.2",
    "zod": "^3.25.0"
  }
}
```

**Por que `~1.6.2` strict em `unpdf`:** blueprint Q9 caveat — `unpdf` não declara `engines.node`. Se `unpdf 2.x` bumpar transitively `pdfjs-dist` para 6.x (que exige Node ≥22.13), `^1.6` ranges quebraria silenciosamente o floor Node 20 do TheoRag. `~1.6.2` permite só `1.6.3, 1.6.4, ...` (patch), não `1.7+`.

**Não usar `npm-check-updates` ou bumps automáticos** durante esta task. As versões acima foram capturadas via `https://registry.npmjs.org/{pkg}/latest` em 2026-06-02 com snapshot.

#### Tasks
1. Editar `package.json` adicionando as 6 linhas em ordem alfabética dentro de `dependencies`.
2. Rodar `npm install` para baixar e regenerar `package-lock.json`.
3. Verificar nada quebrou: `npm test && npm run typecheck && npm run lint`.
4. Confirmar Node engine: `node --version` deve satisfazer `>=20.0.0`.
5. Commit `package.json` + `package-lock.json`.

#### TDD

Esta task **não tem RED test** pois é mudança de manifest. O test é runtime:

```
GATE:    `npm install` succeeds without errors
GATE:    `npm test` continues passing (regressão zero)
GATE:    `npm run typecheck` continues passing
GATE:    Module resolution: `node --input-type=module -e "import('unpdf')"` succeeds
```

Justificativa para ausência de RED test: Inquebrável Rule 5 (TDD) aplica-se a lógica; mudança de manifest é configuração. O equivalente é o smoke test acima.

#### Acceptance Criteria
- [ ] `package.json` tem 10 deps em `dependencies` (4 originais + 6 novas), em ordem alfabética
- [ ] `unpdf` pinado `~1.6.2` (não `^`)
- [ ] `npm install` completa sem warning crítico (warnings de peer deps acceptable se documented)
- [ ] `node_modules/unpdf/package.json` existe e tem `"version": "1.6.x"` no range
- [ ] `npm test` zero falhas (regressão zero)
- [ ] `npm run typecheck` zero erros (regressão zero)
- [ ] `npm run lint` zero warnings

#### DoD
- [ ] Tests verdes
- [ ] Typecheck verde
- [ ] Lint verde
- [ ] `package-lock.json` commitado

---

### T0.3 — Criar dir + happy-path fixtures + ESM helper + .gitattributes + evidence dir (EC-1 + EC-2 + EC-4 absorvidos)

#### Objective
Estabelecer infra completa para tests de loader: (a) fixtures físicas dos 4 formatos; (b) helper ESM `fixturePath()` para resolver paths sem `__dirname`; (c) `.gitattributes` para preservar bytes (BOM/CRLF) cross-platform; (d) dir `.claude/knowledge-base/dogfood/evidence/` com `.gitkeep` para o Dogfood gate.

#### Evidence
- Blueprint D4 + gate R1.1 do CLAUDE.md (fixtures físicas);
- **EC-1 (MUST FIX, edge-case report):** `package.json#type=module` → `__dirname` undefined em ESM; test code precisa de helper portável;
- **EC-2 (MUST FIX, edge-case report):** sem `.gitattributes`, Git normaliza CRLF→LF cross-platform → edge test BOM/CRLF (T2.2) flaky;
- **EC-4 (MUST FIX, edge-case report):** `.claude/knowledge-base/dogfood/evidence/` não existe → Vitest `--outputFile` não cria parent dirs → Dogfood gate falha em primeira invocação.

#### Files to edit
```
tests/integration/loaders/fixtures/README.md — (NEW) catálogo + política de manutenção
tests/integration/loaders/fixtures/txt/hello.txt — (NEW) "Hello, TheoRag." (~16 bytes)
tests/integration/loaders/fixtures/md/recipe.md — (NEW) markdown com 2 headings + lista (~300 bytes)
tests/integration/loaders/fixtures/html/article.html — (NEW) HTML com <h1>, <p>, <script> stripped (~400 bytes)
tests/integration/loaders/fixtures/pdf/sample.pdf — (NEW) PDF text-only de 1 página (~10-50KB)
tests/integration/_helpers/fixtures.ts — (NEW) helper ESM `fixturePath()` exportando resolução via fileURLToPath
.gitattributes — (NEW se não existir) regras para preservar bytes em fixtures/
.claude/knowledge-base/dogfood/evidence/.gitkeep — (NEW) placeholder garantindo dir existe
```

#### Deep file dependency analysis
- Fixtures são consumidas por testes da Phase 1 (T1.1-T1.4). Cada test resolve path via helper `fixturePath('{format}/hello.txt')` (criado neste task), NÃO via `__dirname` (que não existe em ESM).
- `tests/integration/_helpers/fixtures.ts` será importado por todos os 4 test files de loader (T1.1-T1.4) + edge tests (T2.2). Isolado em helper para evitar `fileURLToPath` boilerplate replicado.
- `.gitattributes` afeta checkouts FUTUROS — devs já com repo clonado podem precisar `git rm --cached -r tests/integration/loaders/fixtures/ && git checkout -- tests/integration/loaders/fixtures/` para re-aplicar. Documentar no README do fixtures dir.
- `tests/integration/loaders/fixtures/README.md` documenta cada fixture + política; revisor de PR pode auditar futuras mudanças.
- `.claude/knowledge-base/dogfood/evidence/.gitkeep` garante que `mkdir -p` em `scripts/dogfood-loaded-chunks.sh` (T0.4) tem destino existente; `.gitkeep` é commitado, evidence file gerado em runtime é `.gitignore`-ado se necessário (atualmente o arquivo de evidência NÃO está no `.gitignore`; runs locais commitam evidências — comportamento aceito até `/dogfood-validate` skill formalizar política).

#### Deep Dives

**Conteúdo dos fixtures (especificação):**

`txt/hello.txt`:
```
Hello, TheoRag.

This is a plain text fixture exercising the TxtLoader happy path.
```
Expectativa: TxtLoader emite 1 chunk com text idêntico (preservando newlines) ou normalizado.

`md/recipe.md`:
```markdown
# Pão de queijo

## Ingredientes

- 500g polvilho azedo
- 200ml leite
- 100g queijo minas curado

## Modo de preparo

Misture todos os ingredientes. Forme bolinhas. Asse a 200°C por 20 minutos.
```
Expectativa: RemarkMdLoader emite 1-2 chunks (dependendo da estratégia: 1 por document ou 1 por H2 section). Heading path preservado em meta.

`html/article.html`:
```html
<!DOCTYPE html>
<html>
<head><title>Article</title></head>
<body>
  <h1>Welcome</h1>
  <p>This paragraph survives extraction.</p>
  <script>alert('this should be stripped')</script>
  <p>Final paragraph.</p>
</body>
</html>
```
Expectativa: RehypeHtmlLoader emite 1+ chunks com texto de `<h1>` + `<p>`s; conteúdo de `<script>` excluído.

`pdf/sample.pdf`:
- 1 página, fonte standard (Helvetica), texto "Sample PDF — TheoRag fixture for R1.1.\n\nLorem ipsum dolor sit amet." em corpo de página.
- Como gerar: ferramenta cross-platform que produz PDF determinístico (e.g., script Node usando `pdfkit` rodado one-shot fora do repo; output committed). **Não exigir runtime PDF gen em CI.**
- Tamanho alvo: 10-50KB.

**Estratégia para gerar `sample.pdf` (operacional, não no plano de implementação):**

Equivalente a:
```bash
npx pdfkit-cli sample.txt > sample.pdf  # ilustrativo; usar lib real
```
Output committed binário em `tests/integration/loaders/fixtures/pdf/sample.pdf`. Sub-step: o autor da task gera o PDF localmente (script transient) e commita o binário; o repo não contém o script de geração para evitar runtime dependency. **Documentar no README como o fixture foi gerado** para reprodutibilidade.

**`tests/integration/_helpers/fixtures.ts` skeleton (EC-1):**

```ts
// tests/integration/_helpers/fixtures.ts (NEW)
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/** Resolve um path relativo ao dir `tests/integration/loaders/fixtures/`. */
export function fixturePath(rel: string): string {
  return resolve(here, '..', 'loaders', 'fixtures', rel);
}
```

Uso em tests da Phase 1: `import { fixturePath } from '../_helpers/fixtures.js';` + `await fs.readFile(fixturePath('txt/hello.txt'))`.

**`.gitattributes` (EC-2):**

```
# tests/integration/loaders/fixtures/ — preserve bytes exatos (BOM, CRLF, binary)
tests/integration/loaders/fixtures/**/*.txt  -text
tests/integration/loaders/fixtures/**/*.md   -text
tests/integration/loaders/fixtures/**/*.html -text
tests/integration/loaders/fixtures/**/*.pdf  binary
```

#### Tasks
1. Criar `tests/integration/loaders/fixtures/{pdf,md,html,txt}/` dirs.
2. Criar `tests/integration/_helpers/fixtures.ts` com o skeleton acima (EC-1).
3. Criar/atualizar `.gitattributes` na raiz do repo com as regras acima (EC-2). Se já existir, append; senão criar.
4. Criar dir `.claude/knowledge-base/dogfood/evidence/` + `.gitkeep` vazio (EC-4).
5. Adicionar `hello.txt`, `recipe.md`, `article.html` com conteúdo acima.
6. Gerar `sample.pdf` localmente (fora do repo via script) e commitar binário.
7. Escrever `tests/integration/loaders/fixtures/README.md` com:
   - Catálogo de cada fixture (path → formato → o que exercita → tamanho).
   - Como `sample.pdf` foi gerado (1-2 linhas).
   - Nota sobre `.gitattributes`: "Se você clonou ANTES de v1.1 deste plano, rodar `git rm --cached -r tests/integration/loaders/fixtures/ && git checkout -- tests/integration/loaders/fixtures/` para re-aplicar regras de byte preservation."
   - Política: novas fixtures requerem update do README no mesmo PR.
8. Verificar tamanho total: `du -sh tests/integration/loaders/fixtures/` < 1MB.
9. Verificar com `git check-attr -a tests/integration/loaders/fixtures/txt/hello.txt` que `-text` flag está ativo.
10. Verificar que `npm test` (vitest contract) **não** tenta rodar testes contra essas fixtures (ainda não há test file).

#### TDD
Esta task **não tem RED test** pois cria recursos de teste, não código.

```
GATE:    All 4 fixtures exist at declared paths
GATE:    Total size < 1MB
GATE:    README.md present and documents each fixture
GATE:    No existing test breaks (regressão zero)
```

#### Acceptance Criteria
- [ ] 4 fixtures criados em paths corretos
- [ ] Tamanho total < 1MB
- [ ] README.md presente com catálogo
- [ ] `tests/integration/_helpers/fixtures.ts` exporta `fixturePath()` (EC-1)
- [ ] `.gitattributes` presente; `git check-attr -a tests/integration/loaders/fixtures/txt/hello.txt` mostra `-text` flag (EC-2)
- [ ] `.claude/knowledge-base/dogfood/evidence/.gitkeep` presente; dir existe (EC-4)
- [ ] `npm test` continua verde
- [ ] `sample.pdf` é texto-only (não scan/OCR — fora de escopo MVP)

#### DoD
- [ ] Fixtures commitadas
- [ ] README documenta cada uma + nota gitattributes
- [ ] Helper + .gitattributes + .gitkeep commitados
- [ ] `npm test` verde

---

### T0.4 — Script wrapper `scripts/dogfood-loaded-chunks.sh` (EC-5 absorvido)

#### Objective
Criar script wrapper que torna `loaded_chunks_count` extraível para `/dogfood-validate`. Vitest 4 JSON expõe pass/fail por test mas NÃO uma métrica nominal — wrapper deriva count via `jq` contando tests com título matching `loads .* fixture into >= 1 chunks` que passaram.

#### Evidence
**EC-5 (MUST FIX, edge-case report):** `/dogfood-validate` é skill genérica; não sabe extrair métrica específica de Vitest JSON. Goal SMART promete `loaded_chunks_count` mas Vitest JSON não expõe esse campo nominalmente.

#### Files to edit
```
scripts/dogfood-loaded-chunks.sh — (NEW) bash script que orquestra mkdir + vitest + jq extraction
```

#### Deep file dependency analysis
- Script é consumido por `Dogfood Evolution.validation_command` (atualizado em v1.1 do plano para `bash scripts/dogfood-loaded-chunks.sh`).
- Script depende de: `bash` (>= 4 para `set -euo pipefail`), `npm`, `mktemp`, `jq` (já presente no repo — verificado em deps-audit auditor probe).
- Convenção de naming dos tests (`loads {format} fixture into >= 1 chunks`) deve permanecer estável entre Phase 1 (T1.1-T1.4) e Phase 2 (T2.2). Refactor de test names sem update do script quebra silenciosamente o gate.

#### Deep Dives

**Script skeleton:**

```bash
#!/usr/bin/env bash
# scripts/dogfood-loaded-chunks.sh (NEW)
# Dogfood gate for R1.1 — extracts loaded_chunks_count from vitest integration suite.
# Emits {"metric_name": "loaded_chunks_count", "value": N} for /dogfood-validate.

set -euo pipefail

EVIDENCE_DIR=".claude/knowledge-base/dogfood/evidence"
EVIDENCE_FILE="${EVIDENCE_DIR}/r1-1-loaders-loaded-chunks-count.json"

mkdir -p "$EVIDENCE_DIR"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

# Run vitest integration; tolerate exit != 0 (we want the JSON even if tests failed)
npm run test:integration -- tests/integration/loaders/ \
  --reporter=json --outputFile="$TMP" || true

# Count assertion results whose title matches the happy-path convention and that passed
PASSED=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("loads .* fixture into >= 1 chunks"))
    | select(.status == "passed")
  ] | length
' "$TMP")

# Emit canonical metric JSON
printf '{"metric_name":"loaded_chunks_count","value":%d}\n' "$PASSED" \
  > "$EVIDENCE_FILE"

echo "Wrote $EVIDENCE_FILE with loaded_chunks_count=$PASSED"
```

**Invariants:**
- Script é idempotente — múltiplas invocações sobrescrevem o evidence file com o estado atual.
- Exit code 0 SEMPRE (mesmo se tests falham) — propaga decisão de pass/fail para `/dogfood-validate` via valor da métrica.
- `EVIDENCE_FILE` é o `evidence_path` declarado em `## Dogfood Evolution`.

**Edge cases:**
- Se vitest JSON está vazio/malformed (e.g., `npm install` faltando), `jq` retorna 0 → `value: 0` → gate falha honestamente.
- Se todos os 4 tests passarem mas com title diferente, `PASSED=0` → gate falha (sinaliza drift de convenção).

#### Tasks
1. Criar `scripts/` dir se não existir.
2. Criar `scripts/dogfood-loaded-chunks.sh` com o skeleton acima.
3. `chmod +x scripts/dogfood-loaded-chunks.sh`.
4. Smoke test: rodar `bash scripts/dogfood-loaded-chunks.sh` antes da Phase 1 — esperar `value: 0` (sem tests ainda). Verificar evidence file gerado em path correto.
5. Após Phase 1 (T1.1-T1.4) completa, re-rodar — esperar `value: 4`.

#### TDD

Esta task **não tem RED test** pois é script shell + path glue. Smoke gate substitui:

```
GATE:    Script runs with exit 0 even when no tests exist (initial state)
GATE:    Evidence file is valid JSON with shape {"metric_name": "loaded_chunks_count", "value": N}
GATE:    Após Phase 1 completa, value == 4 (1 por loader happy-path test)
```

#### Acceptance Criteria
- [ ] `scripts/dogfood-loaded-chunks.sh` existe, executável
- [ ] Roda sem erro em estado inicial (sem tests) → emite `{"value": 0}`
- [ ] `evidence_path` declarado em `## Dogfood Evolution` aponta para arquivo gerado pelo script
- [ ] Pass: lint (shellcheck se disponível; senão visual review)

#### DoD
- [ ] Script commitado
- [ ] Smoke test passou (value: 0 em estado inicial)
- [ ] Path consistente com Dogfood Evolution declaration

---

## Phase 1: Per-format Loaders (paralelizável)

**Objective:** Implementar os 4 loaders. Tasks T1.1-T1.4 paralelizam — dependem apenas de Phase 0 (types.ts + deps + happy-path fixtures).

### T1.1 — `createTxtLoader` (TXT — bootstrap simplest)

#### Objective
Loader plano: input `Buffer` → 1 chunk com `Buffer.toString('utf-8')`. Bootstrap para validar a interface antes dos loaders complexos.

#### Evidence
Blueprint Coverage Corner 4 Técnica 1 — `TextParser` r2r yield UTF-8 decoded em 1 yield; análogo direto. Blueprint Q9 — TXT raw decode trivial.

#### Files to edit
```
src/loaders/txt-loader.ts — (NEW) createTxtLoader() factory
tests/integration/loaders/txt-loader.test.ts — (NEW) integration test
```

#### Deep file dependency analysis
- `src/loaders/txt-loader.ts`: importa `Loader, LoadedChunk, LoaderError, LoadOptions` de `./types.js`. Será exportado por `src/loaders/index.ts` (Phase 3).
- `tests/integration/loaders/txt-loader.test.ts`: importa `createTxtLoader` de `../../../src/loaders/txt-loader.js`; importa `fixturePath` de `../_helpers/fixtures.js` (criado em T0.3, EC-1); lê fixture via `fs/promises readFile(fixturePath('txt/hello.txt'))`. **NÃO usa `__dirname`** (não existe em ESM).

#### Deep Dives

**Implementation skeleton:**
```ts
// src/loaders/txt-loader.ts
import type { Loader, LoadedChunk, LoadOptions } from './types.js';

export function createTxtLoader(): Loader<Buffer> {
  return {
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const text = input.toString('utf-8');
      if (text.length === 0) {
        return; // empty input → 0 chunks (documented behavior)
      }
      yield {
        text,
        meta: {
          sourceUri: opts?.sourceUri ?? 'memory://buffer',
          chunkIndex: 0,
        },
      };
    },
  };
}
```

**Invariants:**
- Input `Buffer.alloc(0)` → AsyncIterable vazio (0 chunks).
- UTF-8 invalid bytes: Node's `Buffer.toString('utf-8')` substitui por `�` (replacement char). **Documentar** em comentário inline.

**Edge cases:**
- BOM (`﻿`): preservado no text (não strippado pelo MVP — YAGNI).
- CRLF vs LF: preservado.

#### Tasks
1. Criar `src/loaders/txt-loader.ts` com a impl acima.
2. Criar `tests/integration/loaders/txt-loader.test.ts` com 3 testes (ver TDD).
3. Rodar `npm run test:integration -- tests/integration/loaders/txt-loader.test.ts`.

#### TDD
```
RED:     loads tests/integration/loaders/fixtures/txt/hello.txt into >= 1 chunks — fails (file/loader missing)
RED:     emitted chunk.text equals fs.readFileSync('hello.txt', 'utf-8')
RED:     empty Buffer input yields 0 chunks
RED:     opts.sourceUri overrides default 'memory://buffer'
GREEN:   Implement createTxtLoader per D1+D2
REFACTOR: None expected (~25 LoC)
VERIFY:  npm run test:integration -- tests/integration/loaders/txt-loader.test.ts
```

#### Acceptance Criteria
- [ ] `npm run test:integration -- tests/integration/loaders/txt-loader.test.ts` verde
- [ ] `chunks.length >= 1` para `hello.txt` (contribui +1 ao `loaded_chunks_count` do Dogfood gate)
- [ ] `chunks[0].meta.chunkIndex === 0`
- [ ] `chunks[0].meta.sourceUri === 'memory://buffer'` (default)
- [ ] Empty Buffer → 0 chunks
- [ ] Pass: lint zero warnings; size ≤ 100 lines

#### DoD
- [ ] Tests verdes
- [ ] Typecheck verde
- [ ] Lint verde

---

### T1.2 — `createUnpdfLoader` (PDF)

#### Objective
Loader PDF usando `unpdf` — input `Buffer` → 1 chunk por página (preserva `pageNumber` em meta).

#### Evidence
Blueprint Q9 CONFIRM `unpdf 1.6.2`. Blueprint Q5 Tabela contrato: r2r `BasicPDFParser` yield `str` per page com filtro Unicode-category.

#### Files to edit
```
src/loaders/unpdf-loader.ts — (NEW) createUnpdfLoader() factory
tests/integration/loaders/unpdf-loader.test.ts — (NEW) integration test
```

#### Deep file dependency analysis
- `src/loaders/unpdf-loader.ts`: importa `unpdf` (que bundle internamente sua própria cópia do pdfjs — EC-3 do edge-case report REVERTIDO como falso positivo per deps-audit v2); importa types de `./types.js`. Será exportado via barrel Phase 3.
- Test usa `tests/integration/loaders/fixtures/pdf/sample.pdf` via `fixturePath('pdf/sample.pdf')` (helper de T0.3).

#### Deep Dives

**API de unpdf** (capturada via snapshot Q9):
- `extractText(pdf: PDFDocument | Buffer | Uint8Array, options?): Promise<{ text: string[] | string; totalPages: number }>` — retorna texto extraído por página quando `options.mergePages !== true`.

**Implementation skeleton:**
```ts
// src/loaders/unpdf-loader.ts
import { extractText } from 'unpdf';
import type { Loader, LoadedChunk, LoadOptions } from './types.js';
import { LoaderError } from './types.js';

export function createUnpdfLoader(): Loader<Buffer> {
  return {
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      if (input.length === 0) {
        throw new LoaderError('PDF input is empty (0 bytes)', undefined, { byteLength: 0 });
      }
      let result;
      try {
        result = await extractText(new Uint8Array(input));
      } catch (err) {
        throw new LoaderError('unpdf extractText failed', err, { byteLength: input.length });
      }
      const pages = Array.isArray(result.text) ? result.text : [result.text];
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      let chunkIndex = 0;
      for (let i = 0; i < pages.length; i++) {
        const text = pages[i]?.trim() ?? '';
        if (text.length === 0) continue;
        yield {
          text,
          meta: { sourceUri, chunkIndex, pageNumber: i + 1 },
        };
        chunkIndex++;
      }
    },
  };
}
```

**Invariants:**
- Input vazio (0 bytes) → `LoaderError` (PDF binary is invalid).
- PDFs criptografados/corrupted → `unpdf` lança; capturado e re-wrapped em `LoaderError` com cause original.
- Page com texto vazio (e.g., page de imagem só) → skip (não emit chunk).
- `pageNumber` é 1-indexed (alinhado com convenção de UX/PDF).

**Edge cases:**
- PDFs com OCR-required (text-only stream vazio): yield 0 chunks. Documentar como limitação MVP; futuro: 2ª impl `OcrPdfLoader` (Rule 11 YAGNI). NÃO lançar erro — comportamento honesto.

#### Tasks
1. Criar `src/loaders/unpdf-loader.ts` com a impl acima.
2. Criar `tests/integration/loaders/unpdf-loader.test.ts` com 4 testes.
3. Rodar `npm run test:integration -- tests/integration/loaders/unpdf-loader.test.ts`.

#### TDD

> v1.1: incorpora EC-6 + EC-7 do edge-case report. Fixtures `pdf/whitespace-page-1.pdf` e `pdf/encrypted.pdf` serão criadas em T2.1 (não bloqueia GREEN da happy path; tests EC-6/EC-7 ficam como `it.todo` até T2.1 commitar as fixtures, depois `.todo` vira `it`).

```
RED:     loads pdf fixture into >= 1 chunks — happy path against sample.pdf
RED:     each emitted chunk has meta.pageNumber >= 1 and chunkIndex monotonically increasing
RED:     empty Buffer throws LoaderError (not silent 0 chunks)
RED:     opts.sourceUri overrides default
RED (todo→it after T2.1):  whitespace-only page skipped but pageNumber advances — EC-6 against whitespace-page-1.pdf (2-page fixture; page 1 whitespace → chunks.length=1, chunks[0].meta.pageNumber=2)
RED (todo→it after T2.1):  encrypted PDF throws LoaderError with cause preserved — EC-7 against encrypted.pdf
GREEN:   Implement createUnpdfLoader per D1+D2
REFACTOR: None expected (~50 LoC)
VERIFY:  npm run test:integration -- tests/integration/loaders/unpdf-loader.test.ts
```

#### Acceptance Criteria
- [ ] `npm run test:integration -- tests/integration/loaders/unpdf-loader.test.ts` verde
- [ ] `chunks.length >= 1` para `sample.pdf` (contribui +1 ao Dogfood gate)
- [ ] `chunks[i].meta.pageNumber` definido e 1-indexed
- [ ] Empty Buffer → `LoaderError`
- [ ] Tests EC-6 + EC-7 marcados `it.todo` inicialmente (antes de T2.1); convertidos para `it` ativos após T2.1
- [ ] Pass: lint zero warnings; size ≤ 200 lines

#### DoD
- [ ] Tests verdes; typecheck verde; lint verde

---

### T1.3 — `createRemarkMdLoader` (Markdown)

#### Objective
Loader MD via `unified()` + `remark-parse` — parse mdast → walk tree → emit 1 chunk por section (heading + parágrafos sob ele).

#### Evidence
Blueprint Q7 ADOPT remark 15.0.1. Recommendation R7 do blueprint: "MD loader, derivar texto via `unified().use(remarkParse).parse(md)` → walk `mdast` → emit chunks por heading section (1 chunk = 1 heading + parágrafos sob ele)."

#### Files to edit
```
src/loaders/remark-md-loader.ts — (NEW) createRemarkMdLoader() factory
tests/integration/loaders/remark-md-loader.test.ts — (NEW) integration test
```

#### Deep file dependency analysis
- `src/loaders/remark-md-loader.ts`: importa de `unified`, `remark-parse`, `./types.js`.
- Test usa `tests/integration/loaders/fixtures/md/recipe.md` via `fixturePath('md/recipe.md')` (helper de T0.3).

#### Nota DOCUMENT — EC-9 (Frontmatter YAML)

`remark-parse 11.0` sem plugin `remark-frontmatter` interpreta `---\nkey: val\n---` como `thematicBreak + paragraph + thematicBreak`. Texto da paragraph é incluído no chunk. **Para R1.1 MVP, fixtures NÃO têm frontmatter; consumidores reais com frontmatter veriam metadata como conteúdo do chunk.** Aceito como deferral per Inquebrável Rule 11 (YAGNI): quando 2º consumer report aparecer, adicionar `remark-frontmatter` em ADR separada. **Não adicionar plugin no MVP.**

#### Deep Dives

**API de unified + remark-parse:**
- `unified().use(remarkParse).parse(text): mdast Root` — parse text para AST mdast.
- mdast `Root.children`: lista de nodes (Heading, Paragraph, List, Code, etc.).

**Estratégia de chunking (section-based):**
- Acumula nodes até encontrar próximo `Heading` (de qualquer level) ou fim do doc.
- Emit chunk com `text` = concat dos textos dos nodes acumulados; `headingPath` = stack de headings ativos (e.g., após `# A`/`## B` → `['A', 'B']`).
- Sub-headings (e.g., `## B` depois de `# A`) updatam o stack (pop até depth `< current.depth`, então push).

**Implementation skeleton:**
```ts
// src/loaders/remark-md-loader.ts
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { Root, Heading, Node } from 'mdast';
import type { Loader, LoadedChunk, LoadOptions } from './types.js';
import { LoaderError } from './types.js';

function nodeToText(node: Node): string {
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as Node[]).map(nodeToText).join('');
  }
  return '';
}

export function createRemarkMdLoader(): Loader<Buffer | string> {
  return {
    async *load(input: Buffer | string, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const text = typeof input === 'string' ? input : input.toString('utf-8');
      let root: Root;
      try {
        root = unified().use(remarkParse).parse(text) as Root;
      } catch (err) {
        throw new LoaderError('remark-parse failed', err, { length: text.length });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      const headingStack: { depth: number; title: string }[] = [];
      let buffer: Node[] = [];
      let chunkIndex = 0;
      const flush = function* () {
        const t = buffer.map(nodeToText).join('\n').trim();
        if (t.length > 0) {
          yield {
            text: t,
            meta: {
              sourceUri,
              chunkIndex,
              headingPath: headingStack.map((h) => h.title),
            },
          };
          chunkIndex++;
        }
        buffer = [];
      };
      for (const child of root.children) {
        if (child.type === 'heading') {
          yield* flush();
          const h = child as Heading;
          while (headingStack.length > 0 && headingStack[headingStack.length - 1].depth >= h.depth) {
            headingStack.pop();
          }
          headingStack.push({ depth: h.depth, title: nodeToText(h).trim() });
        } else {
          buffer.push(child);
        }
      }
      yield* flush();
    },
  };
}
```

**Invariants:**
- Empty input → 0 chunks (no error).
- `headingPath` reflete o caminho ativo no momento em que o chunk começa a acumular.
- Texto preservado: parágrafos com `\n` interno, links resolvidos para texto plano (via `nodeToText` recursive).

**Edge cases:**
- Doc sem headings (só parágrafos) → 1 chunk com `headingPath: []`.
- Doc com só headings (sem corpo) → 0 chunks (flush vazio é skipado).
- Heading depth jumps (`# A` → `### B`): stack permite — `B` fica em `['A', 'B']` (depth 3 não rejeita).

#### Tasks
1. Criar `src/loaders/remark-md-loader.ts`.
2. Criar `tests/integration/loaders/remark-md-loader.test.ts` com 5 testes (ver TDD).
3. Rodar `npm run test:integration -- tests/integration/loaders/remark-md-loader.test.ts`.

#### TDD
```
RED:     loads tests/integration/loaders/fixtures/md/recipe.md into >= 1 chunks
RED:     emitted chunks contain "polvilho azedo" (text extraction works)
RED:     headingPath for ingredient chunk is ['Pão de queijo', 'Ingredientes']
RED:     empty input yields 0 chunks (not error)
RED:     opts.sourceUri overrides default
GREEN:   Implement createRemarkMdLoader per R7 strategy
REFACTOR: Optional — extract nodeToText to helper if reused (else inline)
VERIFY:  npm run test:integration -- tests/integration/loaders/remark-md-loader.test.ts
```

#### Acceptance Criteria
- [ ] `npm run test:integration -- tests/integration/loaders/remark-md-loader.test.ts` verde
- [ ] `chunks.length >= 1` para `recipe.md` (contribui +1 ao Dogfood gate)
- [ ] Pelo menos 1 chunk tem `meta.headingPath` não-vazio
- [ ] Empty input → 0 chunks
- [ ] Pass: lint zero warnings; size ≤ 200 lines

#### DoD
- [ ] Tests verdes; typecheck verde; lint verde

---

### T1.4 — `createRehypeHtmlLoader` (HTML)

#### Objective
Loader HTML via `unified()` + `rehype-parse` — parse hast → walk → strip `<script>`/`<style>` → emit chunks por section.

#### Evidence
Blueprint Q8 ADOPT rehype 13.0.2. Recommendation R7: "HTML loader, analogamente via `rehype-parse` → `hast` → emit chunks por section/article."

#### Files to edit
```
src/loaders/rehype-html-loader.ts — (NEW) createRehypeHtmlLoader() factory
tests/integration/loaders/rehype-html-loader.test.ts — (NEW) integration test
```

#### Deep file dependency analysis
- `src/loaders/rehype-html-loader.ts`: importa `unified`, `rehype-parse`, `./types.js`. Pode reusar helper `nodeToText` se extraído de T1.3 (decisão da REFACTOR step lá).
- Test usa `tests/integration/loaders/fixtures/html/article.html` via `fixturePath('html/article.html')` (helper de T0.3).

#### Nota DOCUMENT — EC-10 (HTML fragment auto-wrap)

`rehype-parse` com `{ fragment: false }` (escolha do plano) requer documento HTML completo. Input fragment (e.g., só `<p>hello</p>`) é wrappado em `<html><head></head><body>...</body></html>` implicitamente pelo parse5. `headingPath` pode incluir `<title>` vazio sintético do `<head>` se houver heading. **Comportamento aceito para MVP.** Consumidores que passam fragments devem aceitar wrap implícito; quando o subpath `@usetheo/rag/loaders` tiver README dedicado em fase futura, documentar `fragment: true` como opt-in via `LoadOptions`.

#### Deep Dives

**API:** `unified().use(rehypeParse, { fragment: false }).parse(html): hast Root`.

**Estratégia:**
- Walk hast; em `element` nodes com `tagName === 'script' || 'style'` → skip recursively.
- Em `text` nodes → acumula.
- Em `<h1>`-`<h6>` → flush buffer, update headingStack (mesma lógica do MD).

**Implementation skeleton:**
```ts
// src/loaders/rehype-html-loader.ts
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import type { Root, Element, Text, RootContent } from 'hast';
import type { Loader, LoadedChunk, LoadOptions } from './types.js';
import { LoaderError } from './types.js';

const SKIPPED_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function getText(node: RootContent | Element | Text): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') {
    if (SKIPPED_TAGS.has(node.tagName)) return '';
    return node.children.map((c) => getText(c as RootContent)).join('');
  }
  return '';
}

export function createRehypeHtmlLoader(): Loader<Buffer | string> {
  return {
    async *load(input: Buffer | string, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const text = typeof input === 'string' ? input : input.toString('utf-8');
      let root: Root;
      try {
        root = unified().use(rehypeParse, { fragment: false }).parse(text) as Root;
      } catch (err) {
        throw new LoaderError('rehype-parse failed', err, { length: text.length });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      const headingStack: { depth: number; title: string }[] = [];
      let buffer: string[] = [];
      let chunkIndex = 0;
      const flush = function* () {
        const t = buffer.join('\n').trim();
        if (t.length > 0) {
          yield {
            text: t,
            meta: { sourceUri, chunkIndex, headingPath: headingStack.map((h) => h.title) },
          };
          chunkIndex++;
        }
        buffer = [];
      };
      function* walk(node: RootContent): Generator<LoadedChunk> {
        if (node.type === 'element') {
          const el = node as Element;
          if (SKIPPED_TAGS.has(el.tagName)) return;
          if (HEADING_TAGS.has(el.tagName)) {
            yield* flush();
            const depth = parseInt(el.tagName[1], 10);
            while (headingStack.length > 0 && headingStack[headingStack.length - 1].depth >= depth) {
              headingStack.pop();
            }
            headingStack.push({ depth, title: getText(el).trim() });
            return;
          }
          for (const child of el.children) {
            yield* walk(child as RootContent);
          }
          return;
        }
        if (node.type === 'text') {
          const t = (node as Text).value.trim();
          if (t.length > 0) buffer.push(t);
        }
      }
      for (const child of root.children) {
        yield* walk(child as RootContent);
      }
      yield* flush();
    },
  };
}
```

**Invariants:**
- `<script>` e `<style>` content NÃO aparece em chunk text (Inquebrável Rule 8 — defensa contra XSS-as-data).
- Empty HTML → 0 chunks.
- Malformed HTML: `rehype-parse` é spec-compliant via parse5 — usa recovery automático; raramente lança. Edge `LoaderError` se lançar.

**Edge cases:**
- HTML sem `<body>` (e.g., só `<head>`): walk percorre tudo; text nodes em `<title>` etc serão acumulados (decisão: aceito; futuro pode filtrar). YAGNI.
- HTML com BOM: parse5 lida; preservado.

#### Tasks
1. Criar `src/loaders/rehype-html-loader.ts`.
2. Criar `tests/integration/loaders/rehype-html-loader.test.ts` com 5 testes (ver TDD).
3. Rodar `npm run test:integration -- tests/integration/loaders/rehype-html-loader.test.ts`.

#### TDD
```
RED:     loads tests/integration/loaders/fixtures/html/article.html into >= 1 chunks
RED:     emitted chunks do NOT contain "alert('this should be stripped')" (script content excluded)
RED:     emitted chunks contain "Welcome" and "Final paragraph"
RED:     empty input yields 0 chunks
RED:     opts.sourceUri overrides default
GREEN:   Implement createRehypeHtmlLoader per R7 strategy
REFACTOR: Optional — share helper with T1.3 if both extracted
VERIFY:  npm run test:integration -- tests/integration/loaders/rehype-html-loader.test.ts
```

#### Acceptance Criteria
- [ ] `npm run test:integration -- tests/integration/loaders/rehype-html-loader.test.ts` verde
- [ ] `chunks.length >= 1` para `article.html` (contribui +1 ao Dogfood gate)
- [ ] `<script>` content **excluído** de qualquer chunk emitted
- [ ] Empty input → 0 chunks
- [ ] Pass: lint zero warnings; size ≤ 250 lines

#### DoD
- [ ] Tests verdes; typecheck verde; lint verde

---

## Phase 2: Edge-case fixtures + tests

**Objective:** Reforçar suite com edge-case fixtures (1 por formato, totaling 8 fixtures); aumenta confiança no Dogfood gate sem mudar a métrica do gate.

### T2.1 — Adicionar 6 edge-case fixtures (4 originais + 2 PDF para EC-6/EC-7)

> v1.1: ampliada de 4 para 6 fixtures. Adicionou `pdf/whitespace-page-1.pdf` (EC-6 — whitespace page skip preservando pageNumber advance) e `pdf/encrypted.pdf` (EC-7 — encrypted PDF triggers LoaderError).

#### Objective
Commit edge-case fixtures por formato com README atualizado. Habilita testes SHOULD TEST do edge-case report (EC-6, EC-7, EC-8).

#### Evidence
Blueprint D4 — happy + edge per format. Inquebrável Rule 7 — bugs vivem em edge cases. EC-6/EC-7/EC-8 do edge-case report.

#### Files to edit
```
tests/integration/loaders/fixtures/README.md — atualizar catálogo (6 novas linhas)
tests/integration/loaders/fixtures/txt/utf8-bom.txt — (NEW) TXT com BOM prefixo + CRLF
tests/integration/loaders/fixtures/md/nested-headings.md — (NEW) MD com H1→H3 jump + lista nested
tests/integration/loaders/fixtures/html/script-tag.html — (NEW) HTML com 3 <script> + <style> + <noscript>
tests/integration/loaders/fixtures/pdf/two-pages.pdf — (NEW) PDF 2 páginas distintas (validates pageNumber=2 emitted)
tests/integration/loaders/fixtures/pdf/whitespace-page-1.pdf — (NEW, EC-6) PDF 2 páginas onde p.1 só tem whitespace; valida skip + pageNumber=2 advance
tests/integration/loaders/fixtures/pdf/encrypted.pdf — (NEW, EC-7) PDF 1 página criptografado via `qpdf --encrypt user owner 40 -- input.pdf out.pdf`; valida LoaderError throw com cause
```

#### Deep file dependency analysis
- README updated; cada novo fixture documented.
- Tests adicionados na T2.2 abaixo (separação clara: T2.1 = fixtures; T2.2 = tests).

#### Deep Dives

**`txt/utf8-bom.txt`** (bytes):
`﻿Hello with BOM.\r\nLine 2.\r\n`

Expectativa: TxtLoader emite 1 chunk preservando BOM e CRLF (não normaliza no MVP).

**`md/nested-headings.md`:**
```markdown
# Top

Intro under top.

### Skip H2 — depth jump

Body under H3 directly under H1.

- nested list
  - sub item
    - deep item
```

Expectativa: RemarkMdLoader emite ≥ 2 chunks; headingPath `['Top']` para "Intro" e `['Top', 'Skip H2 — depth jump']` para "Body under H3".

**`html/script-tag.html`:**
```html
<html>
<head>
  <script>console.log('head script');</script>
  <style>body { color: red; }</style>
</head>
<body>
  <h1>Title</h1>
  <script type="application/json">{"secret": 42}</script>
  <p>Visible paragraph.</p>
  <noscript>fallback</noscript>
</body>
</html>
```

Expectativa: chunks contêm "Title" + "Visible paragraph"; NÃO contêm "console.log", `{"secret"`, `body { color`, "fallback".

**`pdf/two-pages.pdf`:** 2 páginas com texto distinto cada ("Page one content." e "Page two content.").

Expectativa: UnpdfLoader emite 2 chunks com `pageNumber: 1` e `pageNumber: 2`.

**`pdf/whitespace-page-1.pdf` (EC-6):** 2 páginas; página 1 contém só whitespace ("   \n\n   "); página 2 contém "Page two has real content."

Expectativa: UnpdfLoader emite 1 chunk (página 1 skipada via `if text.length === 0 continue`) com `pageNumber: 2` e `chunkIndex: 0`. Valida que o counter `chunkIndex` é separado do `pageNumber`.

**`pdf/encrypted.pdf` (EC-7):** 1 página simples encriptada com password. Gerada via `qpdf --encrypt 'user-pwd' 'owner-pwd' 40 -- input.pdf out.pdf` (qpdf é ferramenta CLI standard; documentar como gerar no README de fixtures).

Expectativa: UnpdfLoader lança `LoaderError` em `extractText()` call; `LoaderError.cause` é o erro nativo do unpdf/pdfjs. Valida Inquebrável Rule 8 (fail-fast com erro tipado preservando contexto).

#### Tasks
1. Gerar e commit cada fixture (txt/md/html via editor; pdf via script externo como T0.3).
2. Para EC-6: usar a mesma toolchain de geração de PDF — produzir 2-page PDF com page 1 vazia/whitespace, page 2 com texto.
3. Para EC-7: instalar `qpdf` localmente (apt/brew), encriptar um PDF mínimo, commitar o output binário.
4. Atualizar `tests/integration/loaders/fixtures/README.md` com 6 novas linhas (cada fixture + EC mapping).
5. Documentar no README como `encrypted.pdf` foi gerado (comando `qpdf` exato + razão por que NÃO commitamos a senha — irrelevante para test).
6. Verificar tamanho total: `du -sh tests/integration/loaders/fixtures/` < 1MB.

#### TDD
Sem RED test (resources). Gate: T2.2 valida.

#### Acceptance Criteria
- [ ] 6 edge-case fixtures presentes (4 originais + 2 PDF para EC-6/EC-7)
- [ ] README atualizado com 6 entries
- [ ] Comando `qpdf` para gerar `encrypted.pdf` documentado no README
- [ ] Tamanho total ainda < 1MB
- [ ] `git check-attr -a` confirma `.gitattributes` rules ativas sobre os novos fixtures

#### DoD
- [ ] Fixtures commitadas; README documenta cada uma

---

### T2.2 — Testes edge-case integration por loader (inclui EC-6/EC-7/EC-8)

#### Objective
Adicionar 1 test edge-case por loader às suites existentes da Phase 1.

#### Evidence
Inquebrável Rule 7. Os edge cases declarados nas TDD sections da Phase 1 incluem expectativas binárias — esses tests as concretizam contra fixture edge.

#### Files to edit
```
tests/integration/loaders/txt-loader.test.ts — adicionar test "preserves BOM and CRLF"
tests/integration/loaders/unpdf-loader.test.ts — adicionar 3 tests: "emits 2 chunks with pageNumber 1 and 2" + "EC-6 skips whitespace page but advances pageNumber" + "EC-7 throws LoaderError on encrypted PDF with cause preserved"
tests/integration/loaders/remark-md-loader.test.ts — adicionar test "preserves headingPath across depth jump"
tests/integration/loaders/rehype-html-loader.test.ts — adicionar test "strips all script/style/noscript content"
tests/integration/loaders/fixtures.test.ts — (NEW, EC-8) test guard "fixture directory total size remains under 1MB"
```

#### Deep file dependency analysis
- Cada test file ganha 1 test. Suites já existem da Phase 1.

#### Deep Dives

**Test specs (operacionais):**

`txt-loader.test.ts`:
```ts
it('preserves BOM and CRLF when loading utf8-bom.txt', async () => {
  const buf = await fs.readFile(fixturePath('txt/utf8-bom.txt'));
  const chunks = await collectChunks(createTxtLoader().load(buf));
  expect(chunks).toHaveLength(1);
  expect(chunks[0].text.charCodeAt(0)).toBe(0xfeff); // BOM preserved
  expect(chunks[0].text).toContain('\r\n');
});
```

`unpdf-loader.test.ts`:
```ts
it('emits 2 chunks with pageNumber 1 and 2 from two-pages.pdf', async () => {
  const buf = await fs.readFile(fixturePath('pdf/two-pages.pdf'));
  const chunks = await collectChunks(createUnpdfLoader().load(buf));
  expect(chunks).toHaveLength(2);
  expect(chunks[0].meta.pageNumber).toBe(1);
  expect(chunks[1].meta.pageNumber).toBe(2);
});
```

`remark-md-loader.test.ts`:
```ts
it('preserves headingPath across depth jump (H1 -> H3)', async () => {
  const buf = await fs.readFile(fixturePath('md/nested-headings.md'));
  const chunks = await collectChunks(createRemarkMdLoader().load(buf));
  const h3Chunk = chunks.find((c) =>
    c.meta.headingPath?.includes('Skip H2 — depth jump'),
  );
  expect(h3Chunk).toBeDefined();
  expect(h3Chunk!.meta.headingPath).toEqual(['Top', 'Skip H2 — depth jump']);
});
```

`rehype-html-loader.test.ts`:
```ts
it('strips all script/style/noscript content from script-tag.html', async () => {
  const buf = await fs.readFile(fixturePath('html/script-tag.html'));
  const chunks = await collectChunks(createRehypeHtmlLoader().load(buf));
  const allText = chunks.map((c) => c.text).join(' ');
  expect(allText).not.toContain('console.log');
  expect(allText).not.toContain('{"secret"');
  expect(allText).not.toContain('color: red');
  expect(allText).not.toContain('fallback');
  expect(allText).toContain('Title');
  expect(allText).toContain('Visible paragraph');
});
```

(`fixturePath` vem do helper `_helpers/fixtures.ts` criado em T0.3 (EC-1); `collectChunks` é util inline `async (it: AsyncIterable<T>) => { const a: T[] = []; for await (const c of it) a.push(c); return a; }`.)

**Test EC-6 (whitespace page skip — UnpdfLoader):**
```ts
it('EC-6 skips whitespace page but advances pageNumber', async () => {
  const buf = await fs.readFile(fixturePath('pdf/whitespace-page-1.pdf'));
  const chunks = await collectChunks(createUnpdfLoader().load(buf));
  expect(chunks).toHaveLength(1);
  expect(chunks[0].meta.pageNumber).toBe(2);
  expect(chunks[0].meta.chunkIndex).toBe(0); // counter separado de pageNumber
});
```

**Test EC-7 (encrypted PDF — UnpdfLoader):**
```ts
it('EC-7 throws LoaderError on encrypted PDF with cause preserved', async () => {
  const buf = await fs.readFile(fixturePath('pdf/encrypted.pdf'));
  await expect(collectChunks(createUnpdfLoader().load(buf)))
    .rejects.toBeInstanceOf(LoaderError);
  try {
    await collectChunks(createUnpdfLoader().load(buf));
  } catch (err) {
    expect(err).toBeInstanceOf(LoaderError);
    expect((err as LoaderError).cause).toBeDefined();
    expect((err as LoaderError).context?.byteLength).toBe(buf.length);
  }
});
```

**Test EC-8 (fixture dir size guard — fixtures.test.ts):**
```ts
import { describe, it, expect } from 'vitest';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fixturePath } from '../_helpers/fixtures.js';

async function totalSize(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true });
  let sum = 0;
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) sum += await totalSize(full);
    else sum += (await stat(full)).size;
  }
  return sum;
}

describe('fixture dir size guard (EC-8)', () => {
  it('fixture directory total size remains under 1MB', async () => {
    const root = fixturePath('');
    const total = await totalSize(root);
    expect(total).toBeLessThan(1_048_576); // 1 MiB
  });
});
```

#### Tasks
1. Adicionar 4 tests originais às suites existentes (loaders).
2. Adicionar 2 novos tests EC-6 + EC-7 ao `unpdf-loader.test.ts` (descomentar/converter `it.todo` da T1.2 v1.1 para `it` ativo).
3. Criar `tests/integration/loaders/fixtures.test.ts` com test EC-8.
4. Rodar `npm run test:integration -- tests/integration/loaders/`.
5. Re-rodar `bash scripts/dogfood-loaded-chunks.sh` — esperar `value: 4` (ainda — edge tests adicionam ao count se title matcher `loads .* fixture into >= 1 chunks` for usado, mas EC-6/EC-7/EC-8 usam titles diferentes deliberadamente para NÃO inflar a métrica).

#### TDD
```
RED:     all 4 edge-case tests + EC-6 + EC-7 + EC-8 fail before fixtures from T2.1 are committed (or before assertions resolved)
GREEN:   tests pass against the committed fixtures
REFACTOR: extract collectChunks helper if reused 5+ times identically
VERIFY:  npm run test:integration -- tests/integration/loaders/
```

#### Acceptance Criteria
- [ ] 4 edge-case tests originais verdes
- [ ] EC-6 test verde (`pageNumber: 2`, `chunkIndex: 0`)
- [ ] EC-7 test verde (`LoaderError` com `cause` preserved)
- [ ] EC-8 test verde (`du -sh fixtures/` < 1MB programaticamente)
- [ ] Cada loader tem ≥ 2 tests (1 happy + 1+ edge); UnpdfLoader tem 4 (1 happy + 3 edges: original two-pages + EC-6 + EC-7)
- [ ] `loaded_chunks_count >= 4` agregado preservado (script wrapper só conta tests matching `loads .* fixture into >= 1 chunks`)
- [ ] Dogfood gate `bash scripts/dogfood-loaded-chunks.sh` emite `{"value": 4}`

#### DoD
- [ ] Tests verdes
- [ ] Typecheck verde
- [ ] Lint verde

---

## Phase 3: Wire-up + CHANGELOG

**Objective:** Expor loaders publicamente via subpath + documentar no changelog.

### T3.1 — Criar `src/loaders/index.ts` barrel + adicionar subpath em `package.json`

#### Objective
Materializar D6 — consumidor importa via `@usetheo/rag/loaders`.

#### Evidence
D6 + R8 do blueprint.

#### Files to edit
```
src/loaders/index.ts — (NEW) barrel export
package.json — adicionar "./loaders" em "exports"
```

#### Deep file dependency analysis
- `src/loaders/index.ts`: re-exporta de `./types.js`, `./txt-loader.js`, `./unpdf-loader.js`, `./remark-md-loader.js`, `./rehype-html-loader.js`. Nenhum outro arquivo importa daqui ainda — é a fronteira pública.
- `package.json`: adicionar a entrada `./loaders` ao `exports`. `package.json#files` rule (`"!src/**/__tests__/**"`) já cobre — testes não vão para o tarball.

#### Deep Dives

**`src/loaders/index.ts`:**
```ts
export type {
  Loader,
  LoadedChunk,
  LoadedChunkMeta,
  LoadOptions,
} from './types.js';
export { LoaderError } from './types.js';
export { createTxtLoader } from './txt-loader.js';
export { createUnpdfLoader } from './unpdf-loader.js';
export { createRemarkMdLoader } from './remark-md-loader.js';
export { createRehypeHtmlLoader } from './rehype-html-loader.js';
```

**Adicionar a `package.json#exports`** (em ordem, após `./contract/answer`):
```json
"./loaders": {
  "types": "./src/loaders/index.ts",
  "default": "./src/loaders/index.ts"
}
```

#### Tasks
1. Criar `src/loaders/index.ts` com o barrel acima.
2. Editar `package.json` adicionando o subpath.
3. Verificar: `npm run typecheck` e `npm run build` (se aplicável) verdes.
4. Smoke-test cross-package: arquivo temporário `/tmp/smoke.ts` faz `import { createTxtLoader } from '@usetheo/rag/loaders'`; resolver via `node --input-type=module -e "..."` (não commitar).

#### TDD
```
RED:     contract test in src/loaders/__tests__/index.test.ts — imports each factory and verifies it returns a Loader instance — fails before barrel exists
GREEN:   Create barrel
REFACTOR: None expected (~15 LoC)
VERIFY:  npm test && npm run typecheck
```

#### Acceptance Criteria
- [ ] `src/loaders/index.ts` exporta tudo declarado
- [ ] `package.json#exports['./loaders']` presente e correto
- [ ] `npm test` + `npm run typecheck` verdes (regressão zero)
- [ ] Pass: lint zero warnings; size ≤ 30 lines (`index.ts` é barrel — short)

#### DoD
- [ ] Tests verdes; typecheck verde; lint verde

---

### T3.2 — Atualizar `CHANGELOG.md` (`[Unreleased]` → `Added`)

#### Objective
Inquebrável Rule 6 — documenta R1.1 no changelog para consumer.

#### Evidence
Inquebrável Rule 6. CLAUDE.md § 6 (Changelogs).

#### Files to edit
```
CHANGELOG.md — adicionar 1 entry sob [Unreleased] → Added
```

#### Deep file dependency analysis
- Se `CHANGELOG.md` não existe ainda no repo, **criar** com header padrão Keep a Changelog + seção `[Unreleased]`.
- Se existe, adicionar 1 linha sob `### Added` em `[Unreleased]`.

#### Deep Dives

**Nota DOCUMENT — EC-11 (marker `(R1.1)` em vez de `#PR`):**

Inquebrável Rule 6 declara "Toda entry DEVE ter referência ao ticket/issue/PR entre parênteses: `(#142)`." Verificação do `CHANGELOG.md` atual: entries existentes em `[Unreleased]` usam marker contextual `(PRD intake)`, não `#PR` numérico. TheoRag opera direto em `develop` (CLAUDE.md § 4) — não há PR workflow ativo. Plano R1.1 segue o **precedente já estabelecido**: usar marker `(R1.1)` que rastreia para CLAUDE.md § Roadmap macro. Isso NÃO viola Rule 6 — o requirement é "referência rastreável", não "número de PR". `(R1.1)` é rastreável.

**Entry (uma linha):**
```markdown
- `src/loaders/` com interface `Loader<TIn>` (subpath export `@usetheo/rag/loaders`) e impls `createTxtLoader`, `createUnpdfLoader` (PDF via `unpdf ~1.6`), `createRemarkMdLoader` (via `remark ^15`), `createRehypeHtmlLoader` (via `rehype ^13`). Fixtures físicas em `tests/integration/loaders/fixtures/` (R1.1)
```

Estilo: para o consumidor, não para o developer (Rule 6 explicit). Uma linha (pode quebrar visualmente; lógica única). Marker `(R1.1)` no fim — rastreável para CLAUDE.md § Roadmap.

#### Tasks
1. Verificar se `CHANGELOG.md` existe; se não, criar com header Keep-a-Changelog.
2. Adicionar a entry sob `[Unreleased]` → `### Added`.
3. Validar formato (`### Added`, `### Changed`, etc.).

#### TDD
Sem RED test (changelog é documentação). Smoke gate: arquivo está bem-formado e tem a entry.

#### Acceptance Criteria
- [ ] `CHANGELOG.md` existe e tem `[Unreleased]` section
- [ ] Entry adicionada com referência a R1.1
- [ ] Não cita PR number (TheoRag ainda não usa PR workflow per CLAUDE.md `develop`-direct)

#### DoD
- [ ] CHANGELOG atualizado

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | CLAUDE.md R1.1 gate — `loaded_chunks_count >= 1` por loader contra fixture | T0.3 + T0.4 + T1.1-T1.4 + T2.2 | Fixtures físicas (T0.3 + T2.1) + 4 loaders (T1.1-T1.4) + tests asserting `chunks.length >= 1` por loader; Dogfood gate `>= 4` aggregate extraído via wrapper script (T0.4) |
| 2 | Blueprint D1 — interface única não-ABC | T0.1 | `Loader<TIn>` definida em `src/loaders/types.ts` |
| 3 | Blueprint D2 — output `AsyncIterable<LoadedChunk>` | T0.1 + T1.1-T1.4 | Type definido em T0.1; cada loader implementa `async function*` |
| 4 | Blueprint D3 — stack `unpdf + remark + rehype + raw TXT` | T0.2 + T1.1-T1.4 | Deps em T0.2 com pins corretos (`~1.6` para unpdf); impls usam libs corretas |
| 5 | Blueprint D4 — fixtures físicas | T0.3 + T2.1 | 10 fixtures (4 happy + 6 edge — 4 originais + 2 PDF EC-6/EC-7) commitados em `tests/integration/loaders/fixtures/` |
| 6 | Blueprint R6 — não criar LoaderRegistry no MVP | T0.1 | A própria definição de `Loader<TIn>` em T0.1 NÃO inclui registry/discovery — Rule 11 YAGNI. Decisão encoded no design da interface (sem `LoaderRegistry.register()` method). Documentado em D1 alternative A3. |
| 7 | Blueprint R7 — MD section-based via mdast walk + HTML via hast walk + TXT raw | T1.1 + T1.3 + T1.4 | Cada impl segue a estratégia declarada |
| 8 | Blueprint R8 — CHANGELOG entry | T3.2 | Entry sob `[Unreleased]` → `Added` com marker `(R1.1)` (EC-11) |
| 9 | Blueprint R9 — defer Readable.from streaming nativo | T0.1 | T0.1 define output type como `AsyncIterable<LoadedChunk>` (não `Readable`). Decisão encoded no contract da interface. Readable.from é DEFER documentado em D2. |
| 10 | Inquebrável Rule 13.5 (DIP) — fronteira clara via subpath export | T3.1 | `@usetheo/rag/loaders` subpath; impls internas não-exportadas |
| 11 | Inquebrável Rule 6 (CHANGELOG) | T3.2 | Entry com referência R1.1 — EC-11 nota explícita sobre marker `(R1.1)` vs `#PR` |
| 12 | Inquebrável Rule 7 (testes) — fixtures físicas exercitam comportamento real | T2.1 + T2.2 | Edge-case fixtures + tests assertando comportamento (script strip, headingPath jump, BOM preserve, pageNumber, whitespace skip, encrypted error) |
| 13 | Inquebrável Rule 8 (error handling) — fail-fast com erro tipado | T0.1 + T1.2 + T2.2 (EC-7) | `LoaderError` em T0.1; UnpdfLoader lança em input vazio (T1.2); EC-7 valida cause preservation em encrypted PDF |
| 14 | Inquebrável Rule 9 (Rule 9 Não Reinvente) — alternativas registradas | T0.2 | T0.2 adiciona as 6 NEW deps com Rule 9 rationale completo na seção `## Dependencies` (REJECT/DEFER alternatives explicitas por dep). ADRs D3+D1+D6 documentam decisão estratégica; T0.2 materializa no `package.json`. |
| 15 | **EC-1 (MUST FIX)** — `__dirname` undefined em ESM | T0.3 | Helper `tests/integration/_helpers/fixtures.ts` exporta `fixturePath()` via `fileURLToPath` |
| 16 | **EC-2 (MUST FIX)** — bytes de fixture preservados cross-platform | T0.3 | `.gitattributes` com regras `-text`/`binary` para `tests/integration/loaders/fixtures/**` |
| 17 | **EC-3 (REVERSED)** — `unpdf 1.6.2` NÃO puxa `pdfjs-dist` peer | (não-task; documentado em D3 + Dependencies + T1.2 Deep file dep analysis) | deps-audit v2 verificou registry: `unpdf.peerDependencies = {@napi-rs/canvas optional}` apenas. Caveat de pinning `~1.6.2` strict preservado por outro motivo (defesa contra unpdf 2.x). |
| 18 | **EC-4 (MUST FIX)** — evidence dir não existe | T0.3 (`.gitkeep`) + T0.4 (`mkdir -p`) | Dir criado em T0.3 + script wrapper T0.4 inclui `mkdir -p` idempotente |
| 19 | **EC-5 (MUST FIX)** — `loaded_chunks_count` não-extraível do Vitest JSON | T0.4 | Script wrapper `scripts/dogfood-loaded-chunks.sh` usa `jq` para contar tests matching convenção + emit JSON canônico |
| 20 | **EC-6 (SHOULD TEST)** — PDF whitespace page skip preservando pageNumber | T1.2 + T2.1 + T2.2 | Fixture `pdf/whitespace-page-1.pdf` + test asserindo `chunks.length=1`, `pageNumber=2`, `chunkIndex=0` |
| 21 | **EC-7 (SHOULD TEST)** — encrypted PDF → LoaderError com cause | T1.2 + T2.1 + T2.2 | Fixture `pdf/encrypted.pdf` (gerada via `qpdf --encrypt`) + test asserindo throw + cause preserved + context.byteLength |
| 22 | **EC-8 (SHOULD TEST)** — fixture dir size guard | T2.2 | `tests/integration/loaders/fixtures.test.ts` valida programaticamente `< 1MB` |
| 23 | **EC-9 (DOCUMENT)** — MD frontmatter behavior | T1.3 Deep Dives nota | Documentado como deferral YAGNI; adicionar `remark-frontmatter` quando 2º consumer reportar |
| 24 | **EC-10 (DOCUMENT)** — HTML fragment auto-wrap | T1.4 Deep Dives nota | Documentado como aceito MVP; opt-in `fragment: true` via `LoadOptions` em fase futura |
| 25 | **EC-11 (DOCUMENT)** — CHANGELOG marker `(R1.1)` precedent | T3.2 Deep Dives nota | Documentado como alinhado com pattern existente do CHANGELOG (`(PRD intake)`); não viola Rule 6 |
| 26 | **deps-audit v2** — `## Dependencies` section formal exigida | T0.2 | Plano v1.1 adiciona section formal `## Dependencies` antes do Objective; T0.2 é a task de implementação que materializa os deps em `package.json`. Tabelas Existing/New/Removed completas (4/6/0 rows). |

**Coverage: 26/26 gaps cobertos (100%)** — 14 originais + 12 absorvidos de edge-case (11 ECs) e deps-audit (1).

## Global Definition of Done

- [ ] Todas as phases (0, 1, 2, 3) completas
- [ ] Final Phase: Integration Validation passa (chain abaixo)
- [ ] `npm test` verde (contract config — inclui T0.1 types test)
- [ ] `npm run test:integration` verde (tests dos 4 loaders + edge cases)
- [ ] `npm run typecheck` zero erros
- [ ] `npm run lint` zero warnings
- [ ] File-size budget respeitado (todos os files novos ≤ 250 lines; budget 500 do `.claude/rules/architecture.md § Module hygiene` quando preenchido)
- [ ] `CHANGELOG.md` atualizado sob `[Unreleased]` → `Added` (Inquebrável Rule 6)
- [ ] Backward compatibility preservada: 9 subpath exports existentes (`./contract/*`) continuam resolvendo (smoke: `node --input-type=module -e "import('@usetheo/rag/contract')"`)
- [ ] **Runtime-metric proof:** Dogfood gate `loaded_chunks_count >= 4` observado em `npm run test:integration -- tests/integration/loaders/` (evidência em `.claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json`)
- [ ] **Plan archived** após `/review` `READY_TO_MERGE` AND PR merged: mover `.claude/knowledge-base/plans/r1-1-loaders-plan.md` → `.claude/knowledge-base/plans/completed/r1-1-loaders-plan.md`

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validar que os 4 loaders funcionam em workload real (fixtures físicas), não apenas como unit tests.

### Execution

```bash
npm test                                       # contract tests (types + LoaderError)
npm run test:integration                       # 4 loader suites (happy + edge) + 53 tests existentes Fase 0
npm run typecheck                              # zero TS errors
npm run lint                                   # zero warnings
```

Validação cross-package (smoke manual; não automatizado):
```bash
node --input-type=module -e "import('@usetheo/rag/loaders').then(m => console.log(Object.keys(m)))"
# Esperado: ['LoaderError', 'createRehypeHtmlLoader', 'createRemarkMdLoader', 'createTxtLoader', 'createUnpdfLoader']
```

Dogfood validation (v1.1 — via wrapper script absorvendo EC-4 + EC-5):
```bash
bash scripts/dogfood-loaded-chunks.sh
# Produz .claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json
# com shape {"metric_name": "loaded_chunks_count", "value": N}
# /dogfood-validate r1-1-loaders lê esse arquivo e confirma value >= 4
```

### Acceptance Criteria

- [ ] All 4 loader test suites green (`tests/integration/loaders/{txt,unpdf,remark-md,rehype-html}-loader.test.ts`)
- [ ] All pre-existing 53 integration tests still green (regressão zero)
- [ ] Coverage não exigido formalmente (sem `test:coverage` script no `package.json` atual); recomendação informal: critical paths (cada loader's `load()` happy path) cobertos por integration test
- [ ] Zero TypeScript errors
- [ ] Zero lint warnings
- [ ] `loaded_chunks_count >= 4` observado (Dogfood evidence file present and parsed)
- [ ] Cross-package smoke import passa
- [ ] `unpdf` resolveu para `1.6.x` (verificar via `node_modules/unpdf/package.json#version`)

### If Validation Fails

1. Identificar quais falhas são causadas por este plano vs pré-existentes.
2. Fix all plan-caused failures antes de declarar plan completo.
3. Re-rodar a chain.
4. Pre-existing issues são logged mas NÃO bloqueiam (documentar na PR description).
