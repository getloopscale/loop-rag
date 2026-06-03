# Blueprint: Multi-format Loaders (PDF + MD + TXT + HTML) — R1.1

> **Version 1.0** — Halt-loop output completo (2 iterações). Sintetiza como `r2r` (Python) e `supavec` (TypeScript) estruturam loaders/parsers para PDF, Markdown, HTML e texto plano, e avalia o ecossistema TypeScript externo (Q7/Q8/Q9 prior_art) para confirmar ou refutar as escolhas do CLAUDE.md (`unpdf` travado; MD/TXT/HTML em aberto #3). Permite ao `/to-plan` de R1.1 decidir: (a) interface `Loader` única vs MVP direto → **D1: interface única minimalista (não-ABC)**; (b) libs por formato com versão pinada + alternativas rejeitadas (Rule 9) → **D3: unpdf + remark + rehype + raw TXT**; (c) shape de output → **D2: AsyncIterable<LoadedChunk>**; (d) padrão de fixture-based integration tests → **D4: LoopScaleRag pioneer; commit fixtures físicas**.

**Slug:** `r1-1-loaders`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r1-1-loaders-plan.md` (v1.1)
**Owner:** paulo
**Generated:** 2026-06-02 via `/discover-execute`
**Confidence verdict:** TBD (será preenchido por `/discover-confidence`)

## Context

CLAUDE.md § Roadmap macro declara R1.1 como Planned com gate `loaded_chunks_count >= 1` por loader. PDF travado em `unpdf`; MD/TXT/HTML é pergunta em aberto #3. Rule 9 (Não Reinvente a Roda) força avaliação de alternativas antes de adotar lib externa. References disponíveis: `.claude/knowledge-base/references/r2r/py/core/parsers/text/` + `.claude/knowledge-base/references/r2r/py/core/parsers/media/` (rich parser layer) e `.claude/knowledge-base/references/supavec/packages/api/` (TS pipeline usando langchain — exemplo de stack que LoopScaleRag explicitamente NÃO usa).

## Objective

Produzir evidência citável que permita decidir, com 95% de confiança, qual lib e qual interface adotar por formato — confirmando ou refutando a hipótese MVP `unpdf + remark + raw + cheerio`.

---

## Coverage Corner 1 — Integration Tests

> Inclui escopo estendido por EC-1 (v1.1 do plano): `tests/unit/document/` + cross-reference com `tests/integration/test_documents.py`.

### r2r — **EC-3 acionado: r2r não testa parsers diretamente**

**Achado central (Q1):** das 3 fontes investigadas (`tests/unit/document/{test_documents.py, test_chunks.py, test_document_processing.py}`) + cross-reference com `tests/integration/test_documents.py`, **ZERO testes exercitam um parser concreto contra um arquivo físico**. Todos passam texto pré-extraído ou chunks pré-cortados.

**Evidência por arquivo:**

| Arquivo | Padrão usado | Citação |
|---|---|---|
| `tests/unit/document/test_documents.py` | Testa só `documents_handler` (DB layer) — cria `DocumentResponse` programaticamente com `DocumentType.TXT` setado manualmente; parser nunca invocado | `.claude/knowledge-base/references/r2r/py/tests/unit/document/test_documents.py:14-50` |
| `tests/unit/document/test_chunks.py` | Hits HTTP `R2RAsyncClient` (`http://localhost:7272`); cria documents passando `chunks=[...]` lista pré-cortada — parsers BYPASS | `.claude/knowledge-base/references/r2r/py/tests/unit/document/test_chunks.py:17-22` |
| `tests/unit/document/test_document_processing.py` | `pytestmark = pytest.mark.skip("Document processing tests need to be updated to match current implementation")` — arquivo INTEIRO desabilitado. Mesmo se ativo, usa `Document(raw_text="...")` programático | `.claude/knowledge-base/references/r2r/py/tests/unit/document/test_document_processing.py:7` |
| `tests/integration/test_documents.py` | 20+ usos de `client.documents.create(raw_text="...")` com strings hardcoded — NUNCA passa caminho de arquivo PDF/MD/HTML/TXT físico | `.claude/knowledge-base/references/r2r/py/tests/integration/test_documents.py:38,72,81,111,125,213,262,286,317,339,358,366,388,425,439,453,504,518,568,582` |

**Confirmação cruzada (Q4 fixture inventory):** zero arquivos `.pdf`, `.md`, `.html`, `.txt` em `r2r/py/tests/` — apenas 39 arquivos `.py`. Não há diretório `fixtures/`, `data/`, ou `samples/` em qualquer profundidade.

**Veredict EC-3 (per halt-loop checkpoint v1.1):** **r2r testa parsers AT ORCHESTRATION LAYER; parsers efetivamente mockados via bypass (texto/chunks já pre-processados são passados ao client). Direct parser fixture pattern para R1.1 NÃO pode ser derivado de r2r — deve vir de prior_art (Q7/Q8/Q9 candidate libs' próprios test patterns) e de invenção própria.** NÃO marcar Q1 BLOCKED — esta observação é evidência forte e tem implicações arquiteturais para LoopScaleRag.

**Implicação arquitetural para LoopScaleRag R1.1:** o gate `loaded_chunks_count >= 1` por loader contra fixture em `tests/integration/loaders/fixtures/` **é mais estrito que o pattern do r2r**. LoopScaleRag deliberadamente exigirá fixtures físicas (PDFs/MDs/HTMLs/TXTs reais commitados sob `tests/integration/loaders/fixtures/`) e exercitará cada loader end-to-end — pattern oposto ao "tudo mockado, passa raw_text" do r2r. Isto é uma escolha de qualidade superior, não imitação.

### supavec

**Não há testes de parser visíveis em `supavec/packages/api/src/`** — o dir `packages/api/src/` contém só `controllers/`, `middleware/`, `routes/`, `utils/`, `server.ts`. Repo-wide check:

```
find .claude/knowledge-base/references/supavec/packages/api -type f -name "*.test.ts" -o -name "*.spec.ts"
→ (empty)
```

Citação: ausência de teste é evidência observável — `.claude/knowledge-base/references/supavec/packages/api/src/` (listagem completa). Conclusão consistente com r2r: nem o ref Python nem o ref TypeScript fornecem padrão direto de fixture-based parser test. **LoopScaleRag pioneer o pattern** seguindo prior_art (test patterns das libs candidatas em Q7/Q8/Q9).

---

## Coverage Corner 2 — Dependencies

### r2r — Python parser dependencies

**Mapeamento format → lib → versão** (cross-referenciando imports dos 7 parsers + `pyproject.toml`):

| Format | Lib(s) usada(s) | Versão (pyproject.toml `[project.optional-dependencies.core]`) | Role | Citação |
|---|---|---|---|---|
| **TXT** | stdlib `bytes.decode("utf-8")` | n/a | raw decode | `.claude/knowledge-base/references/r2r/py/core/parsers/text/text_parser.py:25-30` |
| **MD** | `markdown` + `beautifulsoup4` | `markdown >=3.6,<4.0` + `beautifulsoup4 >=4.12.3,<5.0.0` | MD→HTML→text via DOM walk | `.claude/knowledge-base/references/r2r/py/pyproject.toml:71,77` + `.claude/knowledge-base/references/r2r/py/core/parsers/text/md_parser.py:4,27,37-39` |
| **HTML** | `beautifulsoup4` | `beautifulsoup4 >=4.12.3,<5.0.0` | DOM parse + `.get_text()` | `.claude/knowledge-base/references/r2r/py/core/parsers/text/html_parser.py:4,31-32` |
| **PDF — Basic** | `pypdf` | `pypdf >=4.2.0,<5.0.0` (E `pypdf2 >=3.0.1,<4.0.0` legacy também declarado) | `PdfReader` page extract + Unicode-category filter | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:13,372,380-411` |
| **PDF — OCR** | `mistralai` (API SDK) | `mistralai>=1.5.2` | Mistral OCR API call | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:12,54-66` |
| **PDF — VLM** | `pdf2image` + LLM via `litellm` | `pdf2image>=1.17.0` | render page→image → vision model | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:11,96-140` |
| **PDF — Unstructured** | `unstructured` (via `unstructured-client`) | `unstructured-client ==0.34.0` (`==` exato — único dep pinned exatamente nesta lista) | `partition_pdf()` element extraction | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:427,441-447` |

**Observações:**

1. **`pypdf` + `pypdf2` ambos declarados** — herança histórica (`pypdf2` é fork antigo de `pypdf` que se fundiu de volta). Decisão de Rule 9 para LoopScaleRag: usar SÓ `pypdf` (`unpdf` em TS usa `pdfjs-dist`, não pypdf — vide Q9). Dual-declaration em r2r é provavelmente legado não-limpo.
2. **HTML usa SÓ `beautifulsoup4`** — sem `lxml`/`html.parser`/etc. r2r passa explicitamente `"html.parser"` (parser puro Python da stdlib) em vez de `lxml`. Trade-off velocidade vs deps mínimas. Em TS, análogo seria `node-html-parser` (puro JS) vs `cheerio` (jQuery-like, mais peso) vs `parse5` (HTML5 spec-compliant, mais peso ainda). Material para Q8.
3. **MD vai por HTML intermediate** — `markdown.markdown(data) → BeautifulSoup(html).get_text()`. Perde headings/structure. Em TS, `remark`/`unified` mantém AST e permite extração estrutural. Material para Q7.
4. **PDF tem 4 strategies coexistindo** — sinal de que "uma única lib PDF não cobre todos os casos" mesmo em Python maduro. Reforça **CAVEAT** sobre confirmação de `unpdf` único em Q9: pode ser que LoopScaleRag precise de fallback OCR no futuro (R1.1 MVP foca em `unpdf` text-only, mas D1 deve antever extensibilidade).

### supavec — TypeScript parser dependencies

**Achado central (Q3):** supavec usa `@langchain/community` + `pdf-parse` + `langchain` para o pipeline upload→parse→chunk, **cobrindo apenas 3 dos 4 formatos-alvo de R1.1**: PDF, TXT, MD. HTML NÃO é tratado em `upload-file.ts`.

**Mapeamento format → lib → versão** (de `packages/api/package.json`):

| Format | Lib usada (TS) | Versão | Role | Citação |
|---|---|---|---|---|
| **PDF** | `@langchain/community/document_loaders/fs/pdf` (`PDFLoader`) | `@langchain/community 0.3.22` + `pdf-parse ^1.1.1` (transitive dep do PDFLoader) | wrap `pdf-parse` em `Document[]` | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:6` + `.claude/knowledge-base/references/supavec/packages/api/package.json:21,27` |
| **TXT** | `fs/promises writeFile` + leitura direta como string + `RecursiveCharacterTextSplitter.splitDocuments` para chunkar | `langchain 0.3.8` (text splitter) | raw text passthrough → chunker | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:2,65` |
| **MD** | mesma rota TXT (`isMarkdownFile` detecta extensão `.md` mas trata como text/plain) | n/a (no MD-specific lib) | raw text passthrough → chunker | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:62-66` |
| **HTML** | **NÃO TRATADO** — `upload-file.ts` só reconhece `text/plain`, `text/markdown`, `pdf` | — | gap | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:62-66` |

**Observações:**

1. **Supavec usa langchain — exatamente o que LoopScaleRag NÃO vai usar** (CLAUDE.md: "Sem dep `@langchain/textsplitters`"). Supavec é referência negativa em arquitetura aqui: mostra o pipeline langchain em ação para vermos o que NÃO replicar.
2. **MD tratado como TXT em supavec** — perde estrutura (headings/lists). Para RAG isso é uma escolha de qualidade: structure-preserving (`remark`) seria superior em chunking semântico. Material direto para Q7.
3. **PDF via langchain `PDFLoader` (que envelopa `pdf-parse`)** — `pdf-parse ^1.1.1` é a lib real fazendo o trabalho. Q9 precisa comparar `pdf-parse` vs `unpdf` vs `pdfjs-dist` direto.
4. **HTML completamente ausente** — confirma necessidade de prior_art Q8 (não há ref local para HTML em TS). LoopScaleRag pioneer essa escolha.
5. **`RecursiveCharacterTextSplitter` é separado do loader** — supavec separa loading de chunking (parser produz `Document[]`, splitter divide). Esse padrão alinhou com a decisão de LoopScaleRag de ter `Loader` e `Chunker` como módulos independentes (R1.1 e R1.2 do roadmap).

---

## Coverage Corner 3 — Tools

### r2r — Fixture infrastructure

**Achado central (Q4):** r2r NÃO commita fixtures físicos para os 4 formatos-alvo. Inventário completo:

```bash
find .claude/knowledge-base/references/r2r/py/tests -type f \( -name "*.pdf" -o -name "*.md" -o -name "*.html" -o -name "*.txt" -o -name "*.docx" \)
# (zero results)

find .claude/knowledge-base/references/r2r/py/tests -type d \( -name "data" -o -name "fixtures" -o -name "samples" \)
# (zero results)

find .claude/knowledge-base/references/r2r/py/tests -type f | sed 's/.*\.//' | sort | uniq -c
#  39 py
```

**39 arquivos `.py`, zero outros.** Cita: `.claude/knowledge-base/references/r2r/py/tests/` (listagem completa).

**Como r2r contorna a ausência de fixtures físicos:**

1. **Cria documentos via `raw_text="..."` hardcoded** — strings literais no source dos testes (confirmado em Q1 evidência).
2. **Cria documentos via `chunks=[...]` pré-cortados** — bypass total de parsers (confirmado em Q1 `test_chunks.py`).
3. **Para validações no DB layer**, instancia `DocumentResponse` programaticamente (confirmado em Q1 `test_documents.py`).

**Implicação para LoopScaleRag:** o pattern de r2r NÃO é replicável porque o gate `loaded_chunks_count >= 1` por loader contra fixture exige que o LOADER seja exercitado. LoopScaleRag precisará:

- **Commit fixtures sintéticos pequenos** (10-50KB cada) sob `tests/integration/loaders/fixtures/{pdf,md,html,txt}/` para evitar bloat.
- **Pelo menos 1 fixture "real" e 1 fixture "edge case"** por formato (ex: PDF com OCR-required + PDF text-only; HTML com `<script>` + HTML puro; MD com headings nested + MD flat).
- **Generator commitado** se a aleatoriedade for desejada — script que produz fixture deterministicamente (`tests/integration/loaders/fixtures/_generate.ts`) controlado por seed.
- **Documentação inline** explicando o que cada fixture exercita (qual edge case de qual lib).

Recomendação concreta vai para a seção `## Recommendations` abaixo (R1).

### supavec — Fixture infrastructure

**Não aplicável** — supavec não tem testes (confirmado em Q1). Sem fixtures, sem infraestrutura de fixture. Repo-wide:

```bash
find .claude/knowledge-base/references/supavec/packages/api -type d -name "test*" -o -name "fixture*"
# (zero results)
```

Citação: ausência observada em `.claude/knowledge-base/references/supavec/packages/api/` (listagem). Conclusão consistente com Corner 1: supavec não tem nada a oferecer ao corner Tools nesta dimensão. LoopScaleRag pioneer com seus próprios padrões.

---

## Coverage Corner 4 — Techniques

### Técnica 1 — Interface `AsyncParser[T]` ABC

**`enumerated_async_parser_subclasses_count` (todos os formatos):** **35** subclasses descobertas em `.claude/knowledge-base/references/r2r/py/core/parsers/` (subdirs `text/`, `media/`, `structured/`). Para os 4 formatos-alvo de R1.1: **7 subclasses** (4 PDF + 1 MD + 1 HTML + 1 TXT) — EC-4 invariant satisfeito (≥ 4, com explicação detalhada). EC-2 confirmado: PDF tem 4 impls, não 1.

**Contrato da ABC** (`.claude/knowledge-base/references/r2r/py/core/base/parsers/base_parser.py:1-13`):

```python
from abc import ABC, abstractmethod
from typing import AsyncGenerator, Generic, TypeVar

T = TypeVar("T")

class AsyncParser(ABC, Generic[T]):
    @abstractmethod
    async def ingest(self, data: T, **kwargs) -> AsyncGenerator[str, None]:
        pass
```

**Observações sobre o contrato:**

- **13 linhas, 1 método abstrato** — ABC genuinamente mínima (KISS).
- **Generic `[T]` parametriza só o input** — output é sempre `AsyncGenerator[str, None]` no contrato. Permite inputs heterogêneos (str | bytes | bytes-only para audio) sem variância no output.
- **ZERO construtor na ABC** — cada subclasse define seu próprio. Sem lifecycle methods (`setup`/`teardown`/`close`). Indica que parsers são objetos stateless após construção.
- **`**kwargs` no `ingest`** — flexibilidade para passar opções específicas por formato (e.g., `partition_strategy="hi_res"` em PDFParserUnstructured). Trade-off: perde type safety, ganha extensibilidade.

**Tabela contrato → impl (7 parsers dos 4 formatos-alvo) com DI providers required:**

| Subclasse | Path:linha | DI providers required (constructor args) | Generic T | Output yield (concreto) |
|---|---|---|---|---|
| `TextParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/text/text_parser.py:12` | `config, database_provider, llm_provider` | `str OR bytes` | `str` (decoded UTF-8) |
| `MDParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/text/md_parser.py:14` | `config, database_provider, llm_provider` | `str OR bytes` | `str` (via `markdown` lib + `BeautifulSoup.get_text()`) |
| `HTMLParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/text/html_parser.py:14` | `config, database_provider, llm_provider` | `str OR bytes` | `str` (via `BeautifulSoup.get_text()`) |
| `BasicPDFParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:360` | `config, database_provider, llm_provider` | `str OR bytes` | `str` per page (via `pypdf.PdfReader` + filtro Unicode-category) |
| `OCRPDFParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:28` | `config, database_provider, llm_provider, ocr_provider` (**extra**) | `str OR bytes` | **`dict`** com `content` + `page_number` per page (Mistral OCR) |
| `VLMPDFParser` | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:73` | `config, database_provider, llm_provider, ocr_provider` (**extra**) | `str OR bytes` | `str` per page (vision model via `litellm`) |
| `PDFParserUnstructured` | `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:415` | `config, database_provider, llm_provider, ocr_provider` (**extra**) | `str OR bytes` | `str` (`element.text` via `unstructured.partition.pdf`) |

**Observações sobre divergências de DI e output:**

1. **DI heterogêneo dentro do mesmo formato.** PDF tem 4 impls — `BasicPDFParser` precisa só de 3 providers; `OCRPDFParser`/`VLMPDFParser`/`PDFParserUnstructured` exigem `ocr_provider` extra. Em TS, isto vira either: (a) constructor injection com opcional `{ocrProvider?: OCRProvider}`, OU (b) factory pattern selecionando impl por config (`createPdfLoader({mode: "basic" | "ocr" | "vlm"})`).
2. **Output shape inconsistente.** Apesar do contrato declarar `AsyncGenerator[str, None]`, `OCRPDFParser` na verdade yield `dict[str, ...]` (linha 63-66 do `pdf_parser.py`). **Isto viola a ABC** — bug latente ou comentário desatualizado. Lição para LoopScaleRag: nossa interface TS deve LOCK o output type para evitar essa divergência (TypeScript `unknown` perde benefício; usar discriminated union ou string-only).
3. **Filtro Unicode-category no BasicPDFParser** (linhas 386-411) — extrai apenas chars de categorias linguísticas (`Ll, Lu, Lt, Lm, Lo, Nl, No`) + ranges CJK/Cyrillic/Arabic/Greek/Thai/Hiragana/Katakana. Isto é defesa contra binary garbage em PDFs malformados. Vale considerar análogo em TS (mais simples: `printable-chars + unicode L\* + N\* whitelist`).

**Material direto para a decisão "interface `Loader<T>` única (DIP) vs MVP direto":**

- A favor de **interface única (D1 candidato)**: 7 impls com shape de constructor diferente (3 vs 4 providers) MAS método público idêntico (`ingest(data, **opts)`). Em TS, isso vira `interface Loader<TIn = string | Buffer> { load(data: TIn, opts?: LoadOptions): AsyncIterable<LoadedChunk> }`. KISS satisfeito (interface mínima); Rule 9 satisfeito (todos os 4 formatos já têm precedente Python).
- A favor de **MVP direto sem interface (Rule 11 YAGNI)**: cada formato tem só 1 impl no MVP LoopScaleRag (`unpdf` + 1 MD + 1 HTML + 1 TXT). Interface seria preemptiva — risco de YAGNI. Mas: Q9 pode descobrir que precisamos suportar 2+ PDFs (ex: `unpdf` para casos simples + fallback OCR), o que reintroduz a necessidade.

Decisão real fica em D1 abaixo; este corner traz o material.

### Técnica 2 — Output shape (streaming vs collection vs string)

**Comparação side-by-side r2r vs supavec:**

| Dimensão | r2r (Python) | supavec (TypeScript) |
|---|---|---|
| Tipo declarado | `AsyncGenerator[str, None]` (streaming) | `Promise<Document[]>` (collection sync) |
| Chunk shape | `str` puro (sem metadata por chunk) | `Document { pageContent: string, metadata: Record<string, any> }` |
| Cardinalidade típica | 1 yield por página (PDF) ou 1 yield total (MD/HTML/TXT) | 1 `Document` por página (PDF via langchain) ou 1 `Document` total |
| Backpressure | Sim (consumer drives via `async for`) | Não (tudo materializado em memória) |
| Metadata propagation | Acoplada ao texto (perdida pelo gen) | Estruturada em `metadata` field |
| Citação | `.claude/knowledge-base/references/r2r/py/core/base/parsers/base_parser.py:11` + 7 impls | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:7,65` (via `@langchain/core/documents`) |

**Trade-off analítico para pipeline RAG (`loader → chunker → embedder → vectorstore`):**

| Eixo | Streaming (`AsyncIterable<...>`) | Collection (`Document[]`) | String pura (`string`) |
|---|---|---|---|
| Memória peak | O(chunk_size) | O(file_size) | O(file_size) |
| PDFs grandes (100+ páginas) | OK | OOM risk | OOM risk |
| MD/TXT pequenos | overhead injustificado | natural | natural |
| Metadata por chunk (page #, heading, etc.) | precisa wrap (`AsyncIterable<{text, meta}>`) | nativo | impossível |
| Composabilidade com chunker downstream | natural (`for await of`) | natural (`array.flatMap`) | precisa parse externo |
| Citation tracking (R3.1 do roadmap) | precisa de metadata embarcada | suportado nativo | impossível |

**Observação crítica para LoopScaleRag (informa D2):** o contract layer já existe (`src/core/document/document.ts` + `src/core/chunk/chunk.ts`), e R3.1 (Answer API com citations) exige que cada chunk carregue origem (`source_uri`, `page_number`, etc.). Output `string` puro é DESCARTADO (impossível propagar metadata). A decisão real fica entre:

- **`Document[]`** (estilo supavec/langchain): simples, materializa tudo em memória — OK para MVP onde a maioria dos docs é pequena (≤ 10MB). Pattern já familiar em ecossistema TS RAG.
- **`AsyncIterable<LoadedChunk>`** (análogo a r2r): melhor pressão de memória para PDFs grandes, MAS adiciona complexity. YAGNI ataca: LoopScaleRag MVP tem PDFs grandes? Sem evidência de uso atualmente.

**Observação adicional — `OCRPDFParser` viola seu próprio contrato:** ABC declara `AsyncGenerator[str, None]`, mas `OCRPDFParser.ingest` yield `dict` (`{"content": ..., "page_number": ...}`) — `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:62-66`. Isto é um bug latente em r2r (downstream consumers que esperam `str` quebram silenciosamente em runtime). **Lição para LoopScaleRag:** TypeScript force-checa retorno; usar `AsyncIterable<{text: string; pageNumber?: number; ...}>` discriminated union desde o início evita esse drift.

**Material direto para D2 (Output shape decision) na seção `## ADRs` abaixo.**

---

## Coverage Corner 5 — Prior Art (Rule 9 evaluation — TypeScript ecosystem)

> Forward-compat com cycle-discover v1.1 (declarado em D3 do plano). M2 checker atual ainda valida 4 corners; este 5º não causa cap mas é load-bearing para a decisão final de lib. TXT NÃO tem question prior_art — raw decode é trivial; ADOPT direto.

### Markdown libs — Q7

**Allowlist addition durante esta Q7:** `www.npmjs.com` + `registry.npmjs.org` adicionados ao `.claude/rules/discover-web-allowlist.txt` em 2026-06-02 com rationale "for r1-1-loaders Q7/Q8/Q9 — canonical TS lib metadata pages" (per D6 do plano).

**Candidatos avaliados** (autoritativo via npm registry API; snapshot por URL):

| Lib | Versão | Licença | Deps prod | Maintainers | Pacote canônico | Snapshot |
|---|---|---|---|---|---|---|
| **remark** | 15.0.1 | MIT | 4 (unified, @types/mdast, remark-parse, remark-stringify — todos internos do collective) | 2 | `https://registry.npmjs.org/remark/latest` | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/214cdc73fdf2fea4...md` |
| **markdown-it** | 14.2.0 | MIT | 6 (argparse, entities, linkify-it, mdurl, punycode.js, uc.micro) | 1 (vitaly — bus factor) | `https://registry.npmjs.org/markdown-it/latest` | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/cfd7b29db3b3f39a...md` |
| **marked** | 18.0.4 | MIT | **0** (zero production deps) | 4 | `https://registry.npmjs.org/marked/latest` | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/fd0822e4e2a82c4b...md` |

**Análise por critério Rule 9:**

| Critério | remark 15.0.1 | markdown-it 14.2.0 | marked 18.0.4 |
|---|---|---|---|
| API ergonômica para text extraction (RAG goal) | **Excelente** — AST `mdast` permite extrair texto preservando headings/lists como metadata (ideal para R3.1 citations) | Médio — token stream nativo dificulta AST traversal (per WebSearch synthesis); needs custom walker | Médio — pipeline `marked → HTML → strip tags` (espelha r2r `markdown + bs4`). Funciona mas perde estrutura |
| Manutenção | Ativa (collective unifiedjs, 150+ plugins); cuidado com plugin breakage no micromark | Ativa mas com 1 maintainer | Ativa, 4 maintainers (bus factor mais saudável) |
| Dep tree depth | 4 internos (controlled) | 6 externos | 0 |
| Bundle size | Médio-grande (precisa `unified + remark + remark-parse`) | Médio | Pequeno (zero deps) |
| Licença | MIT ✓ | MIT ✓ | MIT ✓ |
| Compatibility ESM/Node 20+ | ✓ | ✓ | ✓ |

**Veredict Rule 9:**

- **ADOPT remark v15.0.1** — PRINCIPAL recomendação para R1.1. Rationale: (a) AST-based extraction permite preservar headings como metadata, crítico para R3.1 (Answer API com citations precisa de origem semântica do chunk); (b) ecossistema mais maduro para tasks RAG estruturadas; (c) deps são internas do collective (controlled chain). Trade-off aceito: complexity floor maior (precisa `unified + remark + remark-parse` mínimo), mas é overhead único, não runtime cost.
- **DEFER marked como fallback** (revisit 2026-12-02) — se medições reais mostrarem que LoopScaleRag MD docs são majoritariamente flat (sem hierarquia load-bearing), marked com 0 deps + 4 maintainers é alternativa KISS-superior. Não REJECT porque o trade-off é genuíno; só não é o caminho default.
- **REJECT markdown-it** — combinação 6 deps externos + 1 maintainer + token stream architecture (per WebSearch synthesis: "structured text extraction harder") faz dele a opção menos alinhada com o uso RAG. KISS perde para remark (mesma usabilidade com menos friction).

### HTML libs — Q8

### HTML libs — Q8

**Candidatos avaliados** (autoritativo via npm registry API; snapshot por URL):

| Lib | Versão | Licença | Deps prod | Maintainers | Snapshot |
|---|---|---|---|---|---|
| **cheerio** | 1.2.0 | MIT | **~11** (parse5, undici, domutils, domhandler, htmlparser2, cheerio-select, dom-serializer, whatwg-mimetype, encoding-sniffer, parse5-parser-stream, parse5-htmlparser2-tree-adapter) | 2 | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/5ee623ba7900e6ac...md` |
| **parse5** | 8.0.1 | MIT | **1** (entities@^8.0.0) | 5 | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/ace5d53b6322fa79...md` |
| **node-html-parser** | 7.1.0 | MIT | 2 (css-select, he) | 1 (bus factor) | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/89a5e5b6f63118f6...md` |
| **rehype** | 13.0.2 | MIT | 4 (@types/hast, rehype-parse, rehype-stringify, unified — todos internos do collective) | 3 | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/f2e09d2ac29e337b...md` |

URLs canônicos:
- `https://registry.npmjs.org/cheerio/latest`
- `https://registry.npmjs.org/parse5/latest`
- `https://registry.npmjs.org/node-html-parser/latest`
- `https://registry.npmjs.org/rehype/latest`

**Análise por critério Rule 9:**

| Critério | cheerio 1.2.0 | parse5 8.0.1 | node-html-parser 7.1.0 | rehype 13.0.2 |
|---|---|---|---|---|
| API ergonômica para text extraction (RAG goal: strip script/style + get text) | jQuery-like: `$('script, style').remove(); $('body').text()` — 2 linhas | Low-level (SAX/DOM tree) — precisa custom walker | Médio — `parse(html).removeWhitespace().structuredText` | AST `hast`, plugin pipeline — mesma shape da escolha MD remark |
| Arch consistency com MD escolha (remark) | divergente (separate ecosystem) | divergente | divergente | **alinhada** (mesmo collective unifiedjs) |
| Dep tree complexity | 11 deps (inclui parse5 transitivamente — cheerio "wraps" parse5) | 1 dep (minimal) | 2 deps | 4 deps internas |
| Manutenção | 2 maintainers; lib madura | 5 maintainers; spec-compliant HTML5 (mais robusto) | 1 maintainer; "very fast" claim | 3 maintainers; collective ativo |
| Cobertura HTML edge cases | Madura, battle-tested (Stack Overflow #1 answer pra HTML scrape em Node) | HTML5 spec-compliant; mais robusto que cheerio em casos esotéricos (cheerio aliás usa parse5 internamente) | Mais simples; potencialmente quebra em HTML5 complexo | Via rehype-parse (que usa parse5 sob o capô) |
| Licença | MIT ✓ | MIT ✓ | MIT ✓ | MIT ✓ |

**Veredict Rule 9:**

- **ADOPT rehype v13.0.2** — PRINCIPAL recomendação. Rationale: (a) arch consistency com remark (Q7 ADOPT — mesma collective `unifiedjs`); permite reuso do mesmo pipeline `unified()` para MD e HTML, reduzindo cognitive load; (b) AST-based extraction permite preservar estrutura (headings/sections) como metadata, crítico para R3.1 (citations); (c) deps controladas (4 internas + parse5 transitive); (d) 3 maintainers (bus factor saudável). Trade-off: complexity floor maior na configuração inicial (precisa unified pipeline), mas paga única vez.
- **ADOPT cheerio v1.2.0 como ALTERNATIVA EQUIVALENTE** — se LoopScaleRag decidir NÃO comprar a curva de aprendizado da unified collective para HTML (ou seja, se rehype perder na decisão estratégica final), cheerio é o standard de fato TS para HTML extraction. API ergonômica (2 linhas resolvem). Trade-off: 11 deps total (vs 4 da rehype + 1 da parse5 sob o capô). Saudável manutenção. **REFUTA parcialmente CLAUDE.md** que tinha cheerio como hipótese MVP — cheerio funciona MAS rehype é melhor alinhada arquiteturalmente.
- **DEFER node-html-parser v7.1.0** (revisit 2026-12-02) — interessante para casos perf-críticos (claim "very fast"), MAS 1 maintainer é bus-factor risk; revisitar se medição mostrar gargalo de HTML parsing (R1.1 MVP não tem hot path).
- **REJECT parse5 v8.0.1** — para o caso de uso (text extraction simples) é low-level demais. Útil só como dep transitiva (rehype-parse + cheerio ambos usam parse5 sob o capô — escolha implícita de qualquer caminho).

### PDF libs — Q9 (`unpdf` confirmation)

### PDF libs — Q9 (`unpdf` confirmation)

**Candidatos avaliados** (autoritativo via npm registry API; snapshot por URL):

| Lib | Versão | Licença | Deps prod | Maintainers | Engines.node | Snapshot |
|---|---|---|---|---|---|---|
| **unpdf** | 1.6.2 | MIT | `pdfjs-dist` (peer), `@napi-rs/canvas` (optional) | 1 (unjs collective — Anthony Fu / Pooya Parsa) | **não declarado** | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/dcb5ea2a97eef395...md` |
| **pdfjs-dist** (direto, Mozilla) | 6.0.227 | Apache-2.0 | nenhum prod (`@napi-rs/canvas` optional) | 5 | **`>=22.13.0 \|\| >=24`** | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/a41c2e425ad52eaa...md` |
| **pdf-parse** (usado por supavec) | 2.4.5 | Apache-2.0 | `pdfjs-dist@5.4.296`, `@napi-rs/canvas@0.1.80` | 1 | `>=20.16.0 <21 \|\| >=22.3.0` | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/88426d3ddc44afa2...md` |
| **pdf2json** | 4.0.3 | Apache-2.0 | nenhuma | 1 | `>=20.18.0` | `.claude/knowledge-base/discoveries/snapshots/r1-1-loaders/749e7e7cd9858564...md` |

URLs canônicos:
- `https://registry.npmjs.org/unpdf/latest`
- `https://registry.npmjs.org/pdfjs-dist/latest`
- `https://registry.npmjs.org/pdf-parse/latest`
- `https://registry.npmjs.org/pdf2json/latest`

**Achados críticos:**

1. **`unpdf` wraps `pdfjs-dist`** — confirmado via peer dependency. `unpdf` é o wrapper unjs/Antfu ecosystem sobre o canônico Mozilla pdfjs. Arquiteturalmente alinhado com o padrão da indústria.
2. **`pdfjs-dist 6.0.227` direto exige Node ≥22.13** — **INCOMPATÍVEL** com o piso Node ≥20 do LoopScaleRag (CLAUDE.md). Adoção direta de pdfjs-dist@6 quebraria a Stack Travada. `unpdf` mitiga ao pinear (transitivamente) a versão compatível.
3. **`pdf-parse` (usado por supavec)** funciona em Node 20.16+, mas tem 1 maintainer e pina pdfjs-dist 5.4 (mais antigo, perde correções de bugs upstream). É o caminho langchain — LoopScaleRag explicitamente NÃO segue.
4. **`pdf2json` zero deps, mas formato de output é JSON** — heavier que text-only; útil quando precisa coordenadas/layout (NÃO é necessidade RAG MVP). YAGNI ataca.

**Análise por critério Rule 9:**

| Critério | unpdf 1.6.2 | pdfjs-dist 6 direto | pdf-parse 2.4.5 | pdf2json 4.0.3 |
|---|---|---|---|---|
| Compat Node ≥20 (LoopScaleRag stack lock) | ✓ (via pdfjs-dist pinado interno) | ✗ (exige Node ≥22.13) | ✓ (20.16-21 ou 22.3+) | ✓ (≥20.18) |
| ESM-first + runtime-agnostic (browser/Node/Workers) | ✓ (declarado explicitamente) | parcial | ✗ (Node-only effective) | ✗ (Node-only) |
| API ergonômica para text extract | `extractText(pdf)` — uma linha | Manual: `getDocument → pages → getTextContent` (complexo) | `pdf(buffer).then(d => d.text)` | `pdfParser.parseBuffer(buf)` retorna JSON pesado |
| Coverage (versão pdfjs sob o capô) | pdfjs-dist mais recente compatível | latest | pdfjs-dist 5.4 (older) | fork antigo de PDF.js |
| Manutenção | 1 maintainer mas ecossistema unjs ativo | 5 maintainers (Mozilla) | 1 maintainer | 1 maintainer |
| Bus factor | médio (unjs collective tem outros maintainers de fato) | alto | baixo | baixo |
| Licença compat MIT | MIT ✓ (mais permissivo que os 3 outros) | Apache-2.0 ✓ | Apache-2.0 ✓ | Apache-2.0 ✓ |

**Veredict Rule 9:**

- **CONFIRM `unpdf` v1.6.2** — Decisão estratégica da CLAUDE.md **VALIDADA**. Rationale:
  1. Único candidato que combina compat Node ≥20 (LoopScaleRag floor) + ESM + runtime-agnostic + API ergonômica de uma linha (`extractText(pdf)`).
  2. Wraps Mozilla pdfjs-dist (de-facto standard) — adopting pdfjs sem ter de pegar pdfjs-dist 6 (que quebraria Node 20).
  3. Maintainer único na registry mas pertence ao unjs collective (Anthony Fu / Pooya Parsa) com ecossistema TS de alto perfil; bus factor de facto > 1.
  4. MIT > Apache-2.0 (alinhamento perfeito com licença MIT do `looprag`).

  **NÃO há escalation flag para CLAUDE.md** — escolha confirmada com evidência forte; pode permanecer locked.

- **DEFER pdf-parse v2.4.5 como fallback documentado** (revisit 2026-12-02) — se unpdf abandonar manutenção OU se Node 22+ for adotado pela stack (relaxando o floor), pdf-parse vira a alternativa pdfjs-direta de menor friction.

- **REJECT pdfjs-dist direto v6.0.227** — exige Node ≥22.13. Bloqueia o floor Node 20 da Stack Travada (`Strategic?` = `strategic` em CLAUDE.md). Adotar direto exigiria mudança estratégica de Node floor — fora de escopo.

- **REJECT pdf2json v4.0.3** — output JSON é overhead para o caso de uso text-only; YAGNI. Reservar para caso onde coordenadas/layout matter (R3.3+ se surgir).

**Soft caveat para implementação R1.1:**

`unpdf` não declara `engines.node` — LoopScaleRag deve declarar explicitamente em seu próprio `package.json` (`"engines": {"node": ">=20.0.0"}`) e pinar `unpdf` em versão exata (`"unpdf": "1.6.2"` ou `"~1.6"`), evitando surpresas se unpdf 2.x bumpar para pdfjs-dist 6 e quebrar Node 20 transitivamente.

---

## Cross-cutting Comparison

Tabela consolidada side-by-side. 5 linhas (per Acceptance Criteria do plano):

| Dimensão | r2r (Python) | supavec (TypeScript) |
|---|---|---|
| Interface de loader | ABC `AsyncParser[T]` (13 linhas, 1 método abstrato `ingest`); 35 subclasses concretas; DI heterogêneo por subclasse (alguns com extra `ocr_provider`) — citação `.claude/knowledge-base/references/r2r/py/core/base/parsers/base_parser.py:1-13` | Sem interface unificada; cada formato usa lib langchain diferente (`PDFLoader`, `RecursiveCharacterTextSplitter` para TXT/MD). Tudo via `@langchain/community` — citação `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:6,65` |
| Deps por formato | PDF: `pypdf`/`pdf2image`/`mistralai`/`unstructured-client` (4 strategies coexistentes); MD: `markdown` + `beautifulsoup4`; HTML: `beautifulsoup4` puro; TXT: stdlib | PDF: `@langchain/community PDFLoader` (wraps `pdf-parse ^1.1.1`); MD: tratado como TXT (raw); TXT: raw; HTML: **NÃO TRATADO** — citação `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:62-66` |
| Output shape | `AsyncGenerator[str, None]` streaming (yield-per-page no PDF; yield-once em MD/HTML/TXT). **Bug**: `OCRPDFParser` viola contrato yield `dict` — `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:62-66` | `Document[]` (langchain) sync; `pageContent: string` + `metadata: Record<string, any>` por chunk — `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts:65` |
| Error handling no parser | Fail-fast: `BasicPDFParser` raises `ValueError("PDF data must be in bytes format.")` em type mismatch; outros logam + re-raise. ABC não impõe contrato de erro — `.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:378-379` + `:68-70` | Try/catch no nível do controller (Express); erros propagam para HTTP 500. Sem error types tipados — `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts` (controller-level) |
| Test pattern para parser | **Inexistente:** todos os tests passam `raw_text="..."` hardcoded ou `chunks=[...]` pré-cortados; ZERO fixtures físicas em `tests/`. Parsers NUNCA exercitados em integration — `.claude/knowledge-base/references/r2r/py/tests/integration/test_documents.py:38,72,81,111,125,213,262,286,317,339,358,366,388,425,439,453,504,518,568,582` | **Inexistente:** sem testes em `packages/api/src/` (ausência observada) |

## ADRs

> Decisões que emergem da síntese. Cada uma com alternatives + rationale + consequences.

### D1 — Interface `Loader<T>` única desde dia 1 (DIP), MAS minimalista

**Decision:** Definir uma interface TypeScript única `Loader<TIn = string | Buffer>` no MVP, com um método público `load(data: TIn, opts?: LoadOptions): AsyncIterable<LoadedChunk>`. As 4 impls iniciais (PDF/MD/HTML/TXT) implementam essa interface diretamente, **sem ABC com construtor compartilhado**.

**Rationale:**
- Q5 evidencia que mesmo formato (PDF) tem **4 impls com perfis de DI diferentes** em r2r (`OCRPDFParser` exige `ocr_provider` extra; `BasicPDFParser` não). Pré-construir um construtor comum acopla loaders simples a deps que não usam → viola SRP. Por isso LoopScaleRag adota interface (não ABC abstract class com construtor).
- Inquebrável Rule 13.5 (DIP): `core/document/*` pode tipar funções genéricas contra `Loader<T>` sem importar impl concretas.
- Inquebrável Rule 11 (YAGNI): defendemos da tentação OOP de criar `AbstractLoader extends ...` — não há herança compartilhada que vale o overhead.
- Inquebrável Rule 9: precedente Python validado em r2r (`AsyncParser[T]`) com 35 subclasses produtivas — pattern de "1 interface, N impls" é battle-tested.

**Alternatives considered:**
- **A1 — MVP direto sem interface, 4 funções soltas** (`loadPdf`, `loadMarkdown`, ...). Rejeitado: já temos 4 casos concretos no MVP (não é especulação YAGNI), e R3.1 (Answer API) precisa registrar source_uri/source_type por chunk — tipar isso via interface evita 4 conditionals downstream.
- **A2 — ABC abstrata com construtor comum** (`AbstractLoader { constructor(config, deps) }`). Rejeitado pelo motivo SRP acima (DI heterogêneo em r2r) — ABC acoplaria parsers leves a deps pesadas.
- **A3 — Plugin registry com `LoaderRegistry.register(mimetype, factory)`**. Rejeitado: YAGNI no MVP (só 4 formatos hardcoded resolvem); facilmente extraível depois se precisar de discovery dinâmica.

**Consequences:**
- Habilita testes unitários por loader sem mock de superclasse.
- Mantém os 4 loaders independentes — cada um pode evoluir (ex: PDF ganhar OCR mode via 2ª impl `OcrPdfLoader implements Loader<Buffer>` no futuro sem refatorar os outros).
- Adia decisão de plugin registry/discovery para quando 2+ impls do mesmo formato emergirem (Rule 11 YAGNI).
- O contrato da interface precisa LOCK o output type (`AsyncIterable<LoadedChunk>`) para evitar drift como o `OCRPDFParser` do r2r que viola seu próprio contract (`.claude/knowledge-base/references/r2r/py/core/parsers/media/pdf_parser.py:62-66`).

### D2 — Output shape `AsyncIterable<LoadedChunk>` com `LoadedChunk = { text: string; meta?: { page?: number; heading?: string; sourceUri: string } }`

**Decision:** Loaders produzem `AsyncIterable<LoadedChunk>`. `LoadedChunk` tem `text` obrigatório + `meta` opcional carrying chunk-level provenance (page number, heading path, source URI).

**Rationale:**
- Q6 mostra trade-off claro entre streaming (r2r: AsyncGenerator) e collection (supavec: Document[]):
  - Para PDFs grandes (100+ páginas): streaming evita OOM
  - Para MD/TXT pequenos: streaming é overhead trivial (AsyncIterable com 1 yield)
- `AsyncIterable` é o type-safe TypeScript equivalent do `AsyncGenerator` do r2r — natural com `for await of` no chunker downstream.
- R3.1 (Answer API com citations) exige metadata por chunk: page number no PDF, heading path no MD/HTML — `string` puro descarta isso permanentemente. **Refuta** output como `string`.
- `Document[]` (estilo supavec/langchain) é viável MAS força allocation completa em memória — pior para PDFs grandes sem ganho real (`AsyncIterable` materializa via `for await...` trivialmente quando consumer quer).
- Evita o bug do `OCRPDFParser` r2r (yield `dict` violando contrato declarado) — TypeScript force-checa o `LoadedChunk` type no return.

**Alternatives considered:**
- **A1 — `Promise<string>`**. Rejeitado: descarta metadata necessária para R3.1.
- **A2 — `Promise<LoadedChunk[]>`** (estilo supavec). Rejeitado: força in-memory full materialization; perde streaming benefit em PDFs grandes. Consumer pode trivialmente coletar via `for await... push(chunk)` se quiser array.
- **A3 — `Promise<{ chunks: LoadedChunk[]; meta: DocumentMeta }>`** com document-level meta separado. Rejeitado: redundância (document-level meta já vive em `Document` do contract layer R0.1); cada chunk só precisa do que é local a ele.

**Consequences:**
- Cada loader implementa um `async function*` (TS native generator) ou retorna `Readable.from(...)`.
- Chunker downstream (R1.2) consome via `for await of loader.load(buffer)`.
- Citações funcionam: cada chunk carrega `meta.page` (PDF) ou `meta.heading` (MD/HTML) populado pelo loader; R3.1 lê para construir citations.
- Tests verificam shape via `for await...` accumulating into array (`const chunks = []; for await (const c of loader.load(fixture)) chunks.push(c)`).
- **`loaded_chunks_count >= 1` por loader contra fixture** (gate R1.1) é exatamente `chunks.length >= 1` neste shape.

### D3 — Stack de libs por formato (síntese dos verdicts Rule 9 das Q7/Q8/Q9)

**Decision:** MVP R1.1 adopta o seguinte stack:

| Formato | Lib (versão) | Licença | Snapshot |
|---|---|---|---|
| PDF | `unpdf` v1.6.2 | MIT | `dcb5ea2a97eef395...md` |
| MD | `remark` v15.0.1 (+ `remark-parse`, `unified`) | MIT | `214cdc73fdf2fea4...md` |
| HTML | `rehype` v13.0.2 (+ `rehype-parse`, `unified`) | MIT | `f2e09d2ac29e337b...md` |
| TXT | stdlib `Buffer.toString('utf-8')` | n/a | n/a |

**Rationale:** ver verdicts detalhados em Q7/Q8/Q9 do Corner 5. Síntese:
- `unpdf` confirma a escolha da CLAUDE.md (único candidato compat Node ≥20 + ESM + runtime-agnostic + MIT).
- `remark` + `rehype` da mesma collective `unifiedjs` dão arch consistency entre MD e HTML loaders.
- TXT raw decode é trivial (rejeitar `chardet`/auto-encoding-detection: YAGNI; UTF-8 default cobre 99% dos casos; opt-in se reportado problema).

**Alternatives considered (resumo):** `pdfjs-dist` direto (incompat Node 20), `pdf-parse` (langchain way), `markdown-it`/`marked` (verdict Q7), `cheerio`/`parse5`/`node-html-parser` (verdict Q8).

**Consequences:**
- `package.json` adiciona 5 deps prod: `unpdf`, `remark`, `remark-parse`, `unified`, `rehype`, `rehype-parse` (5 deps prod + transitivas controladas).
- `engines.node` deve ser declarado em `package.json` explicitamente (`"node": ">=20.0.0"`) — unpdf não declara mas a stack LoopScaleRag declara.
- `package.json` deve pinear `unpdf` em `~1.6` para evitar surpresas se unpdf 2.x bumpar para pdfjs-dist 6 (que exige Node ≥22).

### D4 — Fixtures físicas commitadas vs gerados; pioneer-pattern (não imitação)

**Decision:** LoopScaleRag commit fixtures físicas pequenas (≤ 50KB) sob `tests/integration/loaders/fixtures/{pdf,md,html,txt}/`. Mínimo 2 fixtures por formato: um "happy path" e um "edge case" (e.g., PDF com glyphs raros / MD com lista nested profunda / HTML com `<script>` inline / TXT com BOM).

**Rationale:** Q1 e Q4 evidenciam que NEM r2r NEM supavec têm padrão de fixture-based parser test que LoopScaleRag possa imitar — r2r passa `raw_text="..."` hardcoded (bypassando parsers), supavec não tem testes em `packages/api/src/`. O gate R1.1 (`loaded_chunks_count >= 1` por loader contra fixture) é **mais estrito que qualquer ref local** — LoopScaleRag pioneer o pattern. Inquebrável Rule 7 (testes só funcionam se exercitarem comportamento real).

**Alternatives considered:**
- **A1 — Geradores programáticos** (script que produz fixture deterministically via seed). Rejeitado para MVP: overhead de manutenção do gerador; fixtures físicas são auditáveis no PR review (alguém pode abrir o PDF e ver). Reservar geradores para R1.2 chunkers (onde variação de input importa mais).
- **A2 — Fixtures externas (download em CI)**. Rejeitado: introduz dependência de rede em CI; YAGNI até precisarmos de fixtures grandes (≥ 1MB).
- **A3 — Imitar r2r passando raw_text hardcoded**. Rejeitado: bypassa parsers — quebra o gate.

**Consequences:**
- Diretório `tests/integration/loaders/fixtures/` adicionado ao repo.
- Cada fixture documentado em `tests/integration/loaders/fixtures/README.md` (qual edge case exercita).
- Tamanho total < 1MB (8 fixtures × ~100KB max).
- Gate de CI: `git diff --stat fixtures/` em PRs alerta sobre mudanças não-intencionais (commit de fixture errada).

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| R1 | Definir interface `Loader<TIn>` em `src/loaders/types.ts` com método único `load(data, opts?): AsyncIterable<LoadedChunk>`. **Não** criar abstract class; cada loader é classe ou função stand-alone que implementa a interface. | Q5, D1, Inquebrável Rules 9/11/13.5 | HIGH |
| R2 | Adicionar 5 deps prod no `package.json`: `unpdf ~1.6`, `remark ^15`, `remark-parse ^11`, `unified ^11`, `rehype ^13`, `rehype-parse ^9`. Pinear `unpdf` strict (`~1.6`) por causa do floor Node 20 (D3 caveat). Declarar `engines.node: ">=20.0.0"`. | Q7/Q8/Q9, D3 | HIGH |
| R3 | Definir `LoadedChunk` type em `src/loaders/types.ts` como `{ text: string; meta?: { page?: number; heading?: string; sourceUri: string } }`. Não permitir output `string` puro nem `Document[]`. TypeScript force-check protege contra drift como o `OCRPDFParser` r2r bug. | Q5, Q6, D2 | HIGH |
| R4 | Criar `tests/integration/loaders/fixtures/{pdf,md,html,txt}/` com 2 fixtures por formato (happy path + edge case) commitados. Tamanho total < 1MB. Acompanhar com `README.md` documentando o que cada fixture exercita. | Q1, Q4, D4 | HIGH |
| R5 | Escrever 1 integration test por loader em `tests/integration/loaders/` que: (a) abre cada fixture do diretório do formato, (b) chama `loader.load(buffer)`, (c) acumula chunks com `for await`, (d) asserta `chunks.length >= 1` E `chunks[0].text.length > 0`. Satisfaz gate R1.1. | Q1, R4 | HIGH |
| R6 | NÃO criar `LoaderRegistry` plugin system no MVP. Adiar para quando emergir 2ª impl do mesmo formato (e.g., `BasicPdfLoader` + `OcrPdfLoader`). | D1 alternative A3, Inquebrável Rule 11 (YAGNI) | MEDIUM |
| R7 | Para o MD loader, derivar texto via `unified().use(remarkParse).parse(md)` → walk `mdast` → emit chunks por heading section (1 chunk = 1 heading + parágrafos sob ele). Para o HTML loader, analogamente via `rehype-parse` → `hast` → emit chunks por section/article. TXT loader emit 1 chunk único. | Q5, Q6, D2, R3 | MEDIUM |
| R8 | Documentar em `CHANGELOG.md` (`[Unreleased]` → `Added`): "src/loaders/ com interface `Loader<T>` + impls PDF (unpdf), MD (remark), HTML (rehype), TXT (raw). Fixtures de integration test sob tests/integration/loaders/fixtures/." Atende Inquebrável Rule 6. | Inquebrável Rule 6 | LOW (depois do MR mergeado) |
| R9 | DEFER decisão de output streaming nativo (Node `Readable.from(...)`) vs `AsyncIterable` puro até medições reais. AsyncIterable cobre 100% dos casos do MVP; Readable só matter se downstream usar `pipe()`. | D2 alternative discussion | LOW |

## Compaction Boundary

**Opt-out declarado:** `compaction_boundary_required: false` — não há `/to-plan` planejado no mesmo session deste discover-execute. Per `discover-blueprint-golden-rule.md` (revisado 2026-06-01), seção é opcional e sua ausência NÃO causa cap.

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| <!-- preencher apenas se Qx for BLOCKED durante o halt-loop --> | | |

## Halt-loop progress (audit trail)

- Iterations used: **2** / 200
- Questions answered: **9** / 9
- Questions blocked: 0
- Citations verified: **20** (path local) + **11** snapshots (URL)
- ADRs synthesized: 4 (D1-D4)
- Recommendations: 9 (R1-R9, HIGH×5 / MEDIUM×2 / LOW×2)
- EC absorptions confirmed: EC-1 (Q1 scope estendido), EC-2 (Q5 enumeração via grep), EC-3 (r2r não testa parsers — observação registrada), EC-4 (subclass_count_q5 = 35 total / 7 target formats), EC-5 (D6 + allowlist additions registradas)
- Allowlist additions durante execute: `www.npmjs.com`, `registry.npmjs.org` (per plan D6)
- Promise emitted at iteration: **2** (BLUEPRINT_COMPLETE)

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r1-1-loaders-plan.md` (v1.1)
- Edge case report: `.claude/knowledge-base/reviews/r1-1-loaders-edge-cases-2026-06-02.md`
- Discover-plan-confidence: `.claude/knowledge-base/reviews/r1-1-loaders-discover-plan-confidence-2026-06-02.md` (SHIPPABLE_WITH_CAVEATS, 89.0)
- Confidence verdict: TBD via `/discover-confidence r1-1-loaders` após este blueprint atingir BLUEPRINT_COMPLETE
- Linked project rules: `.claude/rules/architecture.md` (DIP), `.claude/rules/testing.md` (TDD pyramid + fixtures), `/home/paulo/.claude/CLAUDE.md` § 9 (Rule 9), § 11 (YAGNI), § 13.5 (DIP)
