# Edge Case Review — r1-1-loaders Plan

Data: 2026-06-02
Plano analisado: `.claude/knowledge-base/plans/r1-1-loaders-plan.md` (v1.0)
Tasks analisadas: 11 (T0.1-T0.3, T1.1-T1.4, T2.1-T2.2, T3.1-T3.2)
Edge cases encontrados: 11 (MUST FIX: 5, SHOULD TEST: 3, DOCUMENT: 3)

---

## MUST FIX

### EC-1: `__dirname` não existe em ESM — testes dos 4 loaders quebram em runtime

- **Task afetada:** T1.1, T1.2, T1.3, T1.4 (test skeletons) + T2.2
- **Família:** Format / Boundary
- **Cenário:** `package.json` declara `"type": "module"` → todos os arquivos `.ts` em `tests/` rodam como ESM. Os esqueletos dos tests no plano usam `path.resolve(__dirname, '../fixtures/{format}/...')`. Em ESM nativo, `__dirname` **não é definido**; o test lança `ReferenceError: __dirname is not defined` antes mesmo do primeiro `expect`.
- **Impacto:** TODOS os tests da Phase 1 + Phase 2 falham em runtime → Dogfood gate falha → `/review` bloqueia. Falsa positiva descoberta tarde.
- **Fix sugerido:** trocar `__dirname` por `import.meta.dirname` (Node ≥20.11 — satisfaz `engines.node >=20.0.0`? **Não** — só `20.11+`) **OU** padrão portável `path.dirname(fileURLToPath(import.meta.url))`. Adicionar helper em `tests/integration/_helpers/`:
  ```ts
  // tests/integration/_helpers/fixtures.ts (NEW)
  import { fileURLToPath } from 'node:url';
  import { dirname, resolve } from 'node:path';
  const here = dirname(fileURLToPath(import.meta.url));
  export const fixturePath = (rel: string): string =>
    resolve(here, '..', 'loaders', 'fixtures', rel);
  ```
  Plano deve adicionar **sub-task em T0.3** criando esse helper, e atualizar test skeletons em T1.1-T1.4 + T2.2 para `import { fixturePath } from '../_helpers/fixtures.js'`.

### EC-2: `.gitattributes` ausente — fixture `utf8-bom.txt` (CRLF + BOM) será normalizada cross-platform → edge test flaky

- **Task afetada:** T0.3 + T2.1
- **Família:** Format
- **Cenário:** Git config padrão `core.autocrlf` varia por plataforma. Sem `.gitattributes`, ao fazer checkout em Windows ou em qualquer máquina com `core.autocrlf=true`, Git normaliza CRLF→LF nos `.txt`. O test edge de T2.2 (`preserves BOM and CRLF`) assertаria `chunks[0].text.includes('\r\n')` → falha silenciosa em CI ou em devs com config divergente.
- **Impacto:** Test verde localmente para o autor; vermelho intermitente em PRs de outros devs ou em CI com OS diferente. Classe clássica de "works on my machine".
- **Fix sugerido:** adicionar como sub-step em T0.3 a criação de `.gitattributes` na raiz:
  ```
  # tests/integration/loaders/fixtures/ — preserve bytes exatos
  tests/integration/loaders/fixtures/**/*.txt -text
  tests/integration/loaders/fixtures/**/*.md  -text
  tests/integration/loaders/fixtures/**/*.html -text
  tests/integration/loaders/fixtures/**/*.pdf binary
  ```
  Acceptance criterion de T0.3: `git check-attr -a tests/integration/loaders/fixtures/txt/hello.txt` mostra `-text` flag.

### EC-3: `unpdf ~1.6.2` pinning isolado é insuficiente — `pdfjs-dist 6.x` (Node ≥22.13) pode entrar via transitive resolution

- **Task afetada:** T0.2 + plano-level (D3 caveat)
- **Família:** Boundary / Format
- **Cenário:** Plano pina `unpdf ~1.6.2` strict (correto) MAS `unpdf` declara `pdfjs-dist` como **peer dependency**. NPM 7+ auto-instala peer deps e resolve pelo range mais frouxo que satisfaça TODOS os consumidores. Se `unpdf 1.6.2` aceitar `pdfjs-dist@^5 || ^6`, npm pode escolher `pdfjs-dist@6.0.227` (cuja `engines.node` exige `>=22.13.0`). Em Node 20 (`engines.node` do LoopScaleRag), import de `pdfjs-dist@6` lança em runtime OU emite `EBADENGINE` warning durante install. O caveat declarado no plano D3 menciona o risco mas só pina `unpdf`, não a transitive.
- **Impacto:** Build/test passa em CI rodando Node 22+; falha em Node 20 (floor declarado). Consumidor que usa Node 20 hardcoded vê crash em import de `unpdf`.
- **Fix sugerido:** adicionar à T0.2 uma sub-step que pina `pdfjs-dist` explicitamente em `package.json#dependencies` (versão Node-20-compat):
  ```json
  "pdfjs-dist": "5.4.296"
  ```
  Versão 5.4.296 é a usada por `pdf-parse 2.4.5` (confirmada via snapshot Q9 do blueprint). Alternativa equivalente: usar `package.json#overrides` para forçar:
  ```json
  "overrides": {
    "pdfjs-dist": "5.4.296"
  }
  ```
  Acceptance criterion: `cat node_modules/pdfjs-dist/package.json | grep '"version"'` mostra `5.4.x` E `node --version` em CI satisfaz `engines.node` listado pelo pacote.

### EC-4: Dogfood evidence dir `.claude/knowledge-base/dogfood/evidence/` não existe — `--outputFile` falha sem `mkdir -p`

- **Task afetada:** plano-level (Dogfood Evolution) + Final Phase
- **Família:** I/O / State
- **Cenário:** `validation_command` declara `--outputFile=.claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json`. Vitest 4 chama `fs.writeFileSync(outputFile, ...)` que NÃO cria parent dirs ausentes. Primeira invocação de `/dogfood-validate` falha com `ENOENT: no such file or directory`.
- **Impacto:** Dogfood gate retorna COMMAND_ERROR (severity blocking) → `/review` recusa → falsa sensação de implementação quebrada.
- **Fix sugerido:** trocar `validation_command` para script wrapper que cria o dir antes:
  ```
  validation_command: bash -c "mkdir -p .claude/knowledge-base/dogfood/evidence && npm run test:integration -- tests/integration/loaders/ --reporter=json --outputFile=.claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json"
  ```
  Ou (mais limpo) adicionar `mkdir` como pré-step em T2.2 e commitar `.gitkeep` em `.claude/knowledge-base/dogfood/evidence/` (parent .gitignore permite). Recomendado: `.gitkeep` (idempotente, sem shell-quote-hell no YAML).

### EC-5: `loaded_chunks_count` não é extraível diretamente do Vitest JSON — `/dogfood-validate` não consegue computar a métrica

- **Task afetada:** plano-level (Dogfood Evolution)
- **Família:** Format / Integração
- **Cenário:** Goal SMART promete métrica `loaded_chunks_count`. Vitest 4 `--reporter=json` emite estrutura como:
  ```json
  {"numTotalTests": 12, "numPassedTests": 12, "testResults": [...]}
  ```
  Nenhum campo `loaded_chunks_count`. `/dogfood-validate` é skill GENÉRICA — não sabe que "cada test que passa contendo `loads {format} fixture` conta como +1 chunk". Plano assume que `/dogfood-validate` faz essa extração; ela é específica do contexto.
- **Impacto:** `/dogfood-validate` falha em parsear evidência → COMMAND_ERROR ou FAIL espúrio. Goal SMART formalmente declarado mas não computável.
- **Fix sugerido:** trocar `validation_command` para script de wrap que emite a métrica em formato canônico:
  ```bash
  # scripts/dogfood-loaded-chunks.sh (NEW — sub-task em T2.2)
  #!/usr/bin/env bash
  set -euo pipefail
  mkdir -p .claude/knowledge-base/dogfood/evidence
  TMP=$(mktemp)
  npm run test:integration -- tests/integration/loaders/ --reporter=json --outputFile="$TMP"
  PASSED=$(jq '[.testResults[].assertionResults[] | select(.title | test("loads .* fixture into >= 1 chunks"))] | map(select(.status=="passed")) | length' "$TMP")
  printf '{"metric_name":"loaded_chunks_count","value":%d}\n' "$PASSED" \
    > .claude/knowledge-base/dogfood/evidence/r1-1-loaders-loaded-chunks-count.json
  ```
  Atualizar `validation_command`: `bash scripts/dogfood-loaded-chunks.sh`. Acceptance: arquivo de evidência tem `{"metric_name": "loaded_chunks_count", "value": N}` extraível. Convenção de naming dos tests fica documentada: cada loader test happy-path DEVE ter título `loads {format} fixture into >= 1 chunks` (T1.1-T1.4 TDD checklists já usam esse pattern — consistência preservada).

---

## SHOULD TEST

### EC-6: PDF com página de texto inteiramente vazia (whitespace-only ou OCR-only)

- **Task afetada:** T1.2 + T2.2
- **Teste sugerido:** `test_unpdf_skips_empty_pages_but_advances_pageNumber` — fixture 2-page PDF onde página 1 é só whitespace. Asserta `chunks.length === 1`, `chunks[0].meta.pageNumber === 2`. Confirma que o `continue` no loop não confunde `chunkIndex` com `pageNumber`.

### EC-7: PDF criptografado — `LoaderError` com cause original do `unpdf`

- **Task afetada:** T1.2
- **Teste sugerido:** `test_unpdf_throws_LoaderError_on_encrypted_pdf` — fixture mínima criptografada com password. Asserta `await expect(...).rejects.toBeInstanceOf(LoaderError)` E `.cause` instance de Error nativo do unpdf. Garante que Inquebrável Rule 8 (fail-fast) opera no path de erro também. Fixture: PDF de 1 página criptografada via ferramenta padrão (`qpdf --encrypt user owner 40 -- input.pdf out.pdf`), commitada em `tests/integration/loaders/fixtures/pdf/encrypted.pdf` (~2KB).

### EC-8: Fixture dir size guard — prevenir bloat silencioso em PRs futuros

- **Task afetada:** T0.3 + T2.1
- **Teste sugerido:** `test_fixture_dir_total_size_under_1mb` em `tests/integration/loaders/fixtures.test.ts` — usa `fs/promises readdir` recursivo + `stat`, soma `size`, asserta `< 1_048_576`. Roda em `test:integration`. Mantém honesty do D4 do plano sem depender de revisor humano vigilante.

---

## DOCUMENT

### EC-9: Frontmatter YAML em MD é tratado como conteúdo de texto

- **Risco aceito:** `remark-parse 11.0` sem plugin `remark-frontmatter` interpreta `---\nkey: val\n---` como `thematicBreak + paragraph + thematicBreak`. Texto da paragraph é incluído no chunk. Para R1.1 MVP, fixtures NÃO têm frontmatter; consumidores reais com frontmatter veriam metadata como conteúdo. Aceito como deferral: quando 2º consumer report aparecer (Inquebrável Rule 11 YAGNI), adicionar `remark-frontmatter` em ADR separada. **Adicionar a nota no plano T1.3 Deep Dives.**

### EC-10: HTML fragment (sem `<html><body>...`) é auto-wrapped pelo parse5

- **Risco aceito:** Plano usa `rehype-parse` com `{ fragment: false }`. Input fragment é wrappado em `<html><head></head><body>...</body></html>` implicitamente pelo parse5. Output funciona MAS `headingPath` pode incluir `<title>` vazio do `<head>` synthesized se houver heading. Comportamento aceitável para MVP. **Adicionar nota no plano T1.4 Deep Dives:** "Consumidores que passam fragments devem aceitar wrap implícito; documentar em README do subpath quando criado em fase futura."

### EC-11: Entry no CHANGELOG sem ticket `#` — LoopScaleRag pattern usa marker contextual

- **Risco aceito:** CHANGELOG.md atual usa pattern `(PRD intake)` como marker (verificado no Unreleased existente). Inquebrável Rule 6 exige `(#142)` MAS o repo precede a adoção de PR workflow (`develop`-direct per CLAUDE.md Rule 4). Plano T3.2 segue precedente do CHANGELOG existente: usar `(R1.1)` como marker (rastreável ao roadmap macro). **Adicionar nota no plano T3.2:** "Marker convencional: `(R1.1)` — alinhado com pattern existente do CHANGELOG `(PRD intake)`; não viola Rule 6 porque o ID rastreia para CLAUDE.md § Roadmap macro."

---

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 | 0                 | 0        | 0           | 0        |
| T0.2 | 1                 | 1 (EC-3) | 0           | 0        |
| T0.3 | 2                 | 1 (EC-2 partial) | 1 (EC-8) | 0  |
| T1.1 | 1 (sub de EC-1)   | (EC-1)   | 0           | 0        |
| T1.2 | 3                 | (EC-1)   | 2 (EC-6, EC-7) | 0     |
| T1.3 | 1                 | (EC-1)   | 0           | 1 (EC-9) |
| T1.4 | 1                 | (EC-1)   | 0           | 1 (EC-10)|
| T2.1 | 1 (EC-2 share)    | (EC-2)   | 0           | 0        |
| T2.2 | 0                 | 0        | 0           | 0        |
| T3.1 | 0                 | 0        | 0           | 0        |
| T3.2 | 1                 | 0        | 0           | 1 (EC-11)|
| Plano-level | 3          | 3 (EC-1, EC-4, EC-5) | 0 | 0     |

EC-1 e EC-2 são contados na linha do plano-level também (afetam várias tasks). Total único: 11 edge cases (5 MUST FIX, 3 SHOULD TEST, 3 DOCUMENT).

**Veredicto:** PLANO PRECISA DE AJUSTE

**Justificativa:** 5 MUST FIX são todos failures que pegariam a primeira PR de implementação: 2 issues ESM (`__dirname` + `.gitattributes`) quebram tests em runtime, 1 issue de transitive dep (`pdfjs-dist@6` puxado por `unpdf`) quebra Node 20 floor, 2 issues de Dogfood (dir ausente + métrica não-extraível) quebram o gate slice-level. Nenhum exige refazer arquitetura (D1-D6 sólidas); apenas absorver sub-steps operacionais.

**Edição esperada para v1.1:**
- T0.2: adicionar pin de `pdfjs-dist` (EC-3); 1 linha em `package.json`.
- T0.3: adicionar sub-step `.gitattributes` (EC-2) + helper `_helpers/fixtures.ts` (EC-1); ~10 linhas.
- T1.1-T1.4: trocar `__dirname` por `fixturePath()` import em test skeletons (EC-1); search-replace.
- Dogfood Evolution: substituir `validation_command` por script wrapper (EC-4 + EC-5); criar `scripts/dogfood-loaded-chunks.sh`.
- T2.2: adicionar `tests/integration/loaders/fixtures.test.ts` (EC-8).
- T1.2: adicionar 2 tests (EC-6, EC-7) + fixture `pdf/encrypted.pdf`.
- T1.3 Deep Dives: adicionar nota frontmatter (EC-9).
- T1.4 Deep Dives: adicionar nota fragment mode (EC-10).
- T3.2: adicionar nota convenção `(R1.1)` (EC-11).

Após essas edições, plano fica pronto para `/deps-audit r1-1-loaders` → `/plan-confidence`.
