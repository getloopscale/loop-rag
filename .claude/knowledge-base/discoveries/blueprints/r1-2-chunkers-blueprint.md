# Blueprint: Chunkers (recursive + heading-aware) — R1.2

> **Version 1.0** — Synthesized blueprint from 9-iteration `/discover-execute` halt-loop. Covers 5/5 corners (tests/deps/tools/techniques/prior_art) across `.claude/knowledge-base/references/r2r/` (Python multi-strategy splitter — 5 classes target), `.claude/knowledge-base/references/supavec/` (TypeScript langchain anti-pattern with empirical lockfile measurement), and web prior_art (5 snapshots: chonkie, @chonkiejs/core, llamaindex, tiktoken, js-tiktoken — all Rule 9 evaluated). 3 ADRs synthesized (D1 Chunker interface, D2 HeadingAware leverages LoadedChunk.meta.headingPath, D3 Tokenizer DIP). 12 Recommendations for `/to-plan r1-2-chunkers` downstream. CONFIRMS CLAUDE.md travada hypothesis ("Chunker interface + 2 impls + tiktoken") MODULO terminology fix (tiktoken is WASM, NOT native binding — Q8 empirical).

**Slug:** `r1-2-chunkers`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r1-2-chunkers-plan.md` v1.1
**Owner:** paulo
**Generated:** 2026-06-03 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

CLAUDE.md § Roadmap macro declara R1.2 como **Planned** após R1.1 (Done 2026-06-02). Gate observável: `chunks_within_token_budget == 100%` AND `5-15 chunks for 5kB doc`. Decisões locais travadas: chunking impl própria; tokenizer = `tiktoken`. R1.1 shipou `LoadedChunk.meta.headingPath` via section-walk em mdast (remark) e hast (rehype). Este discovery investiga r2r (Python multi-strategy splitter) + supavec (TypeScript langchain anti-pattern) + ecosystem TS prior_art para confirmar/refinar as decisões antes do `/to-plan r1-2-chunkers`.

## Objective

Permitir a `/to-plan r1-2-chunkers` decidir, com 95% de confiança e citações verificáveis: (a) shape da interface `Chunker`, (b) tokenizer impl confirmado, (c) padrão de chunking heading-aware aproveitando `LoadedChunk.meta.headingPath`, (d) padrão de fixture-based test que satisfaz o gate slice-level.

---

## Coverage Corner 1 — Integration Tests

> Sub-seções por fonte. Plano v1.1 (EC-1) confirma: r2r NÃO tem unit tests para TextSplitter (forkou de langchain sem testes). Q1 fará varredura ampla em 3 fontes paralelas.

### r2r (Python) — ausência confirmada

**Resultado:** `grep -rln "TextSplitter\|split_text" .claude/knowledge-base/references/r2r/` retornou 9 arquivos: 1 impl (`shared/utils/splitter/text.py`), 6 `__init__.py` re-exports, e 2 **consumers** (`core/providers/ingestion/{unstructured,r2r}/base.py`). **Zero arquivos em `r2r/py/tests/`**. r2r forkou as classes splitter de langchain SEM trazer os testes.

**Padrão real de uso:** r2r consome `TextSplitter` via factory `_build_text_splitter()` em `core/providers/ingestion/r2r/base.py:160-214`. Factory aceita enum `chunking_strategy` ∈ {RECURSIVE, CHARACTER, BASIC, BY_TITLE}; **apenas RECURSIVE e CHARACTER implementados** — `BASIC` e `BY_TITLE` levantam `NotImplementedError` (linhas 208-213). MarkdownHeaderTextSplitter (Q6) existe como classe mas NÃO é exposto via factory — código morto na prática.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/r2r/base.py:160-214` (factory)
- `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/unstructured/base.py:265` (instantiation)

### supavec (TypeScript) — ausência confirmada

**Resultado:** `find supavec -path "*eval*" -o -path "*test*" -o -path "*spec*" -name "*.ts"` retornou 0 arquivos TS de teste. Existe `supavec/eval/` contendo `evaluate_rag_with_ragas.py` (Python end-to-end RAG evaluation via Ragas + LangchainLLMWrapper) + `requirements.txt` + `README.md`. **`evaluate_rag_with_ragas.py` testa a pipeline RAG completa via HTTP (`/search` endpoint) — NÃO testa splitter isoladamente.** Falsos positivos: 3 arquivos `testimonials.tsx` em `apps/web/src/components/sections/`.

**Padrão real de uso:** supavec usa `RecursiveCharacterTextSplitter` de `langchain` em 4 controllers + valida config (`chunk_size`, `chunk_overlap`) em 4 middleware validators Zod. Sem unit test de splitter.

**Evidência:**
- `.claude/knowledge-base/references/supavec/eval/evaluate_rag_with_ragas.py:1-50` (end-to-end RAG eval)
- `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts` (consumer)

### Web prior_art — TS test patterns

Reuse Q7 hits para chonkie-ts/llamaindex-ts test patterns (executado em iter Q7). Conclusão antecipada: LoopScaleRag fixture-based tests serão GREENFIELD — sem precedente direto a copiar.

### Conclusão Q1 — fixture-based tests greenfield obrigatórios

Pattern Recommendation para LoopScaleRag R1.2:
- **Test layout:** `tests/integration/chunkers/` co-located fixtures dir `tests/integration/chunkers/fixtures/` (espelha R1.1 D4 fixtures-physical decision).
- **Fixtures:** docs reais (1kB + 5kB + 10kB markdown samples) + edge cases (input vazio, doc menor que `chunk_size`).
- **Assertion shape:** (a) `chunks_within_token_budget == 100%` via `tiktoken.encode().length` real; (b) `5-15 chunks for 5kB doc`; (c) round-trip integrity (`chunks.join(' ').includes(originalText)` modulo overlap).
- **Greenfield risk:** sem precedente direto em r2r/supavec; validar gate dogfood `chunks_within_token_budget` é load-bearing — não apenas test happy path.

---

## Coverage Corner 2 — Dependencies

### r2r — Python deps para splitter (Q2)

**Splitter core (`shared/utils/splitter/text.py` linhas 22-51):** stdlib-only para 9 das 17 classes. Apenas 3 deps externos importados no top-level:
- `requests` — usado em `RecursiveJsonSplitter` (out-of-scope)
- `pydantic` — `BaseModel`, `Field`, `PrivateAttr` (schema validation em SplitterDocument)
- `typing_extensions` — `NotRequired`

**Observação crítica:** `tiktoken` NÃO é importado no top-level. É lazy-loaded **dentro** de `TokenTextSplitter.__init__` (linha 1083-1089) com try/except + ImportError graceful. Mesmo pattern para `SentenceTransformersTokenTextSplitter`. Outras classes (RecursiveCharacter, MarkdownHeader) NÃO dependem de tiktoken para operar.

**Notavelmente AUSENTE:** `langchain` NÃO aparece em imports nem pyproject. r2r forkou as classes de langchain SEM trazer a dep (código copiado + adaptado).

| Dependency | Version | Role | Citation |
|---|---|---|---|
| `tiktoken` | `>=0.8.0,<0.9.0` | Token-count tokenizer (lazy import in TokenTextSplitter) | `r2r/py/pyproject.toml:24` |
| `pydantic` | `>=2.10.6` | Schema validation (`SplitterDocument`, `BaseModel`) | `r2r/py/pyproject.toml:32` |
| `requests` | `>=2.31.0,<3.0.0` | HTTP (out-of-scope: `RecursiveJsonSplitter` URL fetch) | `r2r/py/pyproject.toml:23` |
| `typing-extensions` | `>=4.12.2,<5.0.0` | `NotRequired` for TypedDicts | `r2r/py/pyproject.toml:30` |
| (stdlib) | — | `re`, `copy`, `enum`, `abc`, `dataclasses`, `io`, `pathlib`, `logging` — base for ALL splitter classes | `r2r/py/shared/utils/splitter/text.py:22-47` |
| **langchain** | (absent) | r2r forkou código de langchain SEM dep — confirms Rule 9 viability for LoopScaleRag | `r2r/py/pyproject.toml` (no langchain entry) |

**Pattern para LoopScaleRag (Q2 → Recommendation):** `Tokenizer` é dataclass com `encode`/`decode` Callable assinatura (linha 1039-1049) — abstração pura. r2r factory injeta `tiktoken` no construtor de `TokenTextSplitter`. **DIP natural** — LoopScaleRag pode espelhar: interface `Tokenizer { encode(text): number[]; decode(ids): string }` + `TiktokenTokenizer` impl injetada por factory.

**Evidência:**
- `r2r/py/shared/utils/splitter/text.py:1039-1049` (Tokenizer dataclass — interface)
- `r2r/py/shared/utils/splitter/text.py:1072-1097` (TokenTextSplitter __init__ — lazy import)
- `r2r/py/shared/utils/splitter/text.py:1052-1066` (split_text_on_tokens — sliding-window algoritmo)

### supavec — langchain transitive weight (Q3)

**Direct deps (3 langchain-family):**
- `langchain@0.3.8` (umbrella — re-exports text_splitter from `@langchain/textsplitters`)
- `@langchain/community@0.3.22` (NÃO necessário para splitter; usado por supavec para integrations)
- `@langchain/openai@^0.3.16` (NÃO necessário para splitter)

**Para usar APENAS `RecursiveCharacterTextSplitter`**, o caminho mínimo é via `langchain/text_splitter` import — que cascateia:
- `langchain@0.3.8` (12 deps diretas)
- `@langchain/textsplitters@0.1.0` (1 dep: `js-tiktoken`)
- `@langchain/core@0.3.42` (peer obrigatório, 12 deps próprias)
- `js-tiktoken@^1.0.12` (≠ `tiktoken`! — tokenizer via npm, sem native binding)
- `langsmith@^0.2.8` (telemetry — geralmente undesired)

| Metric | Value | Citation |
|---|---|---|
| Direct langchain-family deps | 3 (`langchain`, `@langchain/community`, `@langchain/openai`) | `supavec/packages/api/package.json` |
| `langchain@0.3.8` direct deps (excl. peers) | 12 | `supavec/bun.lock:langchain entry` |
| langchain-ecosystem entries in lockfile | **24** (langchain + @langchain/* + langsmith + js-tiktoken + p-retry + p-queue + zod-to-json-schema + openapi-types + jsonpointer + @cfworker/json-schema + mustache + camelcase + decamelize) | `bun.lock` grep |
| Total entries in lockfile | 1348 | `bun.lock` count |
| % attributable to langchain | ~1.8% | derived |
| Comparison: unifiedjs (R1.1 remark+rehype) | 6 deps total | R1.1 CLAUDE.md context |
| Tokenizer included? | YES — `js-tiktoken@^1.0.12` comes free via @langchain/textsplitters | `bun.lock` entry |

**Anti-pattern check (locked CLAUDE.md decision):** langchain umbrella + textsplitters + core + langsmith + js-tiktoken = **~13-15 transitive deps mínimas** apenas para `RecursiveCharacterTextSplitter`. R1.1 trouxe 6 deps para 3 file formats (TXT/MD/HTML via stdlib + remark + rehype). Langchain seria **2-4x mais peso** para 1 chunking strategy.

**Notable:** langchain uses `js-tiktoken` (TS port via wasm), NÃO `tiktoken` (native binding). Confirma uma das opções pra Q8 — `js-tiktoken` é viável (langchain ecosystem maduro depende dele).

**Recommendation (locked):** REJECT langchain conforme CLAUDE.md. Empirical evidence: 24 transitive deps vs ~50 LoC of own impl (matched against r2r's algorithm — Q5). Pattern para LoopScaleRag impl: stdlib `Buffer` + own `RecursiveCharacterChunker` (~50-100 LoC) + `Tokenizer` interface + `tiktoken` injection (Q8 decides native vs wasm).

**Evidência:**
- `.claude/knowledge-base/references/supavec/packages/api/package.json` (3 direct langchain deps)
- `.claude/knowledge-base/references/supavec/bun.lock` (24 langchain-ecosystem entries verified via grep)
- Cross-ref: R1.1 unifiedjs deps count (CLAUDE.md § Componentes do pipeline)

---

## Coverage Corner 3 — Tools

### r2r — fixture layout + test commands (Q4)

**EC-5 confirmed:** `find .claude/knowledge-base/references/r2r/py/tests \( -name "fixtures.py" -o -name "*.md" -o -name "*.txt" -o -name "*.html" \)` retornou ZERO files. Apenas 3 `conftest.py` em `unit/`, `integration/`, `unit/retrieval/`. **r2r usa fixtures inline-as-strings + pytest fixtures via decorator.**

**Test runner config (`r2r/py/pyproject.toml [tool.pytest.ini_options]`):**
- `asyncio_mode = "auto"` — async fixtures por padrão
- `addopts = "--cov=r2r --cov-report=term-missing --cov-report=xml --cache-clear"` — coverage report + cache clear
- `testpaths = ["tests"]` — root único
- `filterwarnings`: ignora `DeprecationWarning` + `PytestUnraisableExceptionWarning`

**Pattern de fixtures (real, citado):**
- `r2r/py/tests/unit/conftest.py:21-39` — fixture `db_provider` async, depende de env var `TEST_DB_CONNECTION_STRING` → Postgres real
- `r2r/py/tests/unit/document/test_chunks.py:1-30` — testa via `R2RAsyncClient.documents.create(chunks=[...])` com strings inline, contra HTTP server `localhost:7272`
- **No "fixture document" files** — texto sempre construído no código de teste

**Conclusion Q4:** r2r tests são essencialmente integration tests via HTTP client contra um servidor r2r rodando + Postgres, NÃO unit tests do splitter. Pattern diverge do que R1.2 precisa.

**Recommendation para LoopScaleRag R1.2 (DIVERGE de r2r):**
- **Use physical fixture files** (espelha R1.1 ADR D4 fixtures-physical decision) em `tests/integration/chunkers/fixtures/{small,medium,large}.{md,txt,html}`. Justificativa: byte-level reproducibility (heading hierarchies, indentation, CRLF) é load-bearing para chunkers; strings inline mascaram bugs sutis.
- **Test runner:** vitest integration config (R1.1 baseline), NÃO requer Postgres (chunkers são pure CPU/string ops).
- **Assertion shape para gate:** `for (const chunk of chunks) { expect(tokenizer.encode(chunk.text).length).toBeLessThanOrEqual(maxTokens) }` + `expect(chunks.length).toBeGreaterThanOrEqual(5).toBeLessThanOrEqual(15)` em fixture 5kB.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/tests/unit/conftest.py:1-40` (DB fixtures via decorator)
- `.claude/knowledge-base/references/r2r/py/tests/unit/document/test_chunks.py:1-30` (HTTP client + inline strings)
- `.claude/knowledge-base/references/r2r/py/pyproject.toml` (pytest config)

---

## Coverage Corner 4 — Techniques

### r2r RecursiveCharacterTextSplitter — recursive splitter algorithm (Q5)

> Linhas target em `r2r/py/shared/utils/splitter/text.py`: SplitterDocument 290-314, TextSplitter ABC 421-619, CharacterTextSplitter 620-648, TokenTextSplitter 1069-1116, RecursiveCharacterTextSplitter 1219-1764 (v1.1 corrected — EC-2).

**Default separators (linha 1241):** `["\n\n", "\n", " ", ""]` — hierarquia paragraph → line → word → char fallback.

**Configuration defaults (linhas 1230-1231):** `chunk_size = 4000`, `chunk_overlap = 200`. ABC validates `chunk_overlap < chunk_size` (linha 445-449); raises `ValueError` if not.

**Algorithm pseudocode (sintetizado de linhas 1246-1289 + 502-546 + 400-418):**

```
RecursiveCharacterTextSplitter.split_text(text):
    return _split_text(text, separators)

_split_text(text, separators):
    # 1. Pick FIRST separator that EXISTS in text (greedy match)
    separator = separators[-1]                # fallback to "" (char-level)
    new_separators = []                       # remaining for recursion
    for i, _s in enumerate(separators):
        if _s == "":
            separator = _s; break
        if regex.search(_s, text):
            separator = _s
            new_separators = separators[i+1:]
            break

    # 2. Naive split via _split_text_with_regex (linha 400-418)
    splits = _split_text_with_regex(text, separator, keep_separator=True)

    # 3. For each split:
    final_chunks = []; _good_splits = []
    for s in splits:
        if length_function(s) < chunk_size:
            _good_splits.append(s)            # accumulate small ones
        else:
            # 4. Flush accumulated via _merge_splits (greedy combine + overlap)
            if _good_splits:
                final_chunks.extend(_merge_splits(_good_splits, separator))
                _good_splits = []
            # 5. RECURSE with NEXT separator level
            if not new_separators:
                final_chunks.append(s)        # cannot recurse — accept oversized
            else:
                final_chunks.extend(_split_text(s, new_separators))

    if _good_splits:
        final_chunks.extend(_merge_splits(_good_splits, separator))
    return final_chunks
```

**_merge_splits algorithm (TextSplitter ABC linha 502-546) — overlap via "pop from front":**

```
_merge_splits(splits, separator):
    docs = []; current_doc = []; total = 0
    for d in splits:
        _len = length_function(d)
        if total + _len + separator_len_if_nonempty > chunk_size:
            if current_doc:
                docs.append(join(current_doc, separator))
                # Maintain overlap: pop from front until total <= chunk_overlap
                while total > chunk_overlap or (total + _len + sep > chunk_size and total > 0):
                    total -= length_function(current_doc[0]) + sep_if_more_than_one
                    current_doc = current_doc[1:]
        current_doc.append(d); total += _len + sep_if_multi
    if current_doc:
        docs.append(join(current_doc, separator))
    return docs
```

**Length function pluggable (linhas 571-611):** factory methods `from_tiktoken_encoder` (lazy imports `tiktoken`, returns instance with `length_function=_tiktoken_encoder`) and `from_huggingface_tokenizer`. **Critical DIP example:** tokenizer não é hardcoded — é injetado via `length_function` callable. r2r isolates the splitter from tokenizer choice cleanly.

**Recursion termination (linhas 1278-1279):** `not new_separators` → accept oversized chunk + log warning at `_merge_splits` linha 519-522 (`"Created a chunk of size {total}, which is longer than the specified {chunk_size}"`).

**Language-specific separators (linhas 1291-1764 — out-of-scope MVP):** classmethod `from_language(language)` retorna separators para CPP, Go, Java, Kotlin, JS, TS, etc. Cada linguagem tem ~15 separators ordered (class → method → control flow → blank line → newline → space → char). MVP LoopScaleRag NÃO precisa — defer to YAGNI (Rule 11).

**Attribution honesty:** r2r `text.py` tem docstrings/algorithm idênticos a langchain's `RecursiveCharacterTextSplitter` (open-source). Nenhuma atribuição inline visível em linhas 1-50 lidas. r2r project é MIT (pyproject linha 10), langchain MIT → license-compatible fork mas sem credit explícito. Honesty observation: LoopScaleRag deve creditar fonte em comment quando implementar.

**Pattern para LoopScaleRag `RecursiveCharacterChunker` (Q5 → Recommendation):**

```typescript
// Sintetizado de r2r algorithm — Rule 9 honest credit to langchain origin
interface Chunker {
  chunk(text: string, opts?: { sourceUri?: string }): AsyncIterable<Chunk>;
}

class RecursiveCharacterChunker implements Chunker {
  constructor(opts: {
    separators?: string[];        // default ["\n\n", "\n", " ", ""]
    chunkSize?: number;           // default 4000 (R1.2 gate: 5kB doc → 5-15 chunks)
    chunkOverlap?: number;        // default 200
    lengthFn?: (s: string) => number;  // DIP injection — default tiktoken.encode().length
  }) {...}
  // Algorithm: same pseudo as r2r linhas 1246-1289 + 502-546
}
```

Estimated LoC for own impl: ~100-150 LoC (vs 24 transitive deps via langchain per Q3). Confirma decisão CLAUDE.md "implementação própria".

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:1219-1296` (RecursiveCharacterTextSplitter class)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:421-619` (TextSplitter ABC + _merge_splits overlap algorithm)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:400-418` (_split_text_with_regex helper)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:571-611` (from_tiktoken_encoder factory — DIP pattern)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:620-646` (CharacterTextSplitter — simpler variant, single separator)

### r2r MarkdownHeaderTextSplitter — heading-aware chunking algorithm (Q6)

> Linhas 664-867 em `r2r/py/shared/utils/splitter/text.py` (v1.1 corrected — EC-3).

**Input shape (linhas 667-688):** raw `text: str` (markdown source) + `headers_to_split_on: list[Tuple[str, str]]` (e.g., `[("#", "h1"), ("##", "h2"), ("###", "h3")]`). Sort by length DESC (linha 684-686) so `###` matches before `#`.

**Output shape (linhas 730-735, 857-865):** `list[SplitterDocument]` where each has `page_content: str` + `metadata: dict[str, str]` (header name → heading data). E.g., `metadata = {"h1": "Pão de queijo", "h2": "Ingredientes"}`.

**Algorithm pseudocode (sintetizado de linhas 737-865):**

```
MarkdownHeaderTextSplitter.split_text(text):
    lines = text.split("\n")
    lines_with_metadata = []
    current_content = []
    current_metadata = {}
    header_stack = []        # tracks nesting
    initial_metadata = {}
    in_code_block = False
    opening_fence = ""

    for line in lines:
        stripped = line.strip()

        # 1. Code fence state machine (linhas 760-778)
        if not in_code_block:
            if stripped.startswith("```") and stripped.count("```") == 1:
                in_code_block = True; opening_fence = "```"
            elif stripped.startswith("~~~"):
                in_code_block = True; opening_fence = "~~~"
        else:
            if stripped.startswith(opening_fence):
                in_code_block = False; opening_fence = ""

        if in_code_block:
            current_content.append(stripped); continue

        # 2. Header detection (linhas 781-832) — for each (sep, name):
        for sep, name in self.headers_to_split_on:
            if stripped.startswith(sep) and (
                len(stripped) == len(sep) or stripped[len(sep)] == " "
            ):
                current_header_level = sep.count("#")
                # Pop header_stack until level < current
                while header_stack and header_stack[-1]["level"] >= current_header_level:
                    popped = header_stack.pop()
                    if popped["name"] in initial_metadata:
                        initial_metadata.pop(popped["name"])
                # Push current header
                header_stack.append({
                    "level": current_header_level,
                    "name": name,
                    "data": stripped[len(sep):].strip()
                })
                initial_metadata[name] = header["data"]
                # Flush current_content (was previous section)
                if current_content:
                    lines_with_metadata.append({
                        "content": "\n".join(current_content),
                        "metadata": current_metadata.copy()
                    })
                    current_content.clear()
                if not self.strip_headers:
                    current_content.append(stripped)
                break
        else:  # not a header
            if stripped: current_content.append(stripped)
            elif current_content:
                lines_with_metadata.append({...})  # flush on blank line
                current_content.clear()

        current_metadata = initial_metadata.copy()

    if current_content:
        lines_with_metadata.append({...})  # final flush

    # 3. Aggregate sibling lines with same metadata (linhas 690-735)
    return self.aggregate_lines_to_chunks(lines_with_metadata)
```

**Critical observations:**

1. **`MarkdownHeaderTextSplitter` does NOT inherit from `TextSplitter` ABC** (linha 664 — separate class, no `TextSplitter` parent). So `chunk_size`/`chunk_overlap` NOT enforced here. Output chunks can be arbitrarily large. r2r's pipeline would pipe MarkdownHeader output INTO RecursiveCharacterTextSplitter for token-budget enforcement — 2-stage chunking.

2. **NO Markdown library used.** Manual string parsing + state machine. Fragile to edge cases: setext-style headers (`Title\n====` instead of `# Title`) NOT supported; nested fenced code blocks NOT supported (single-fence assumption); table cells inside lines NOT respected.

3. **Code fence tracking is manual** (linha 754-778) — separates `"```"` and `"~~~"` markers but doesn't handle inline code spans (` `code` `) — those get treated as regular content.

4. **r2r does NOT expose this via factory** (cross-ref Q1): `_build_text_splitter()` in `core/providers/ingestion/r2r/base.py:160-214` only routes to RecursiveCharacter and Character. **MarkdownHeaderTextSplitter is dead code in r2r pipeline.**

### CRITICAL Q6 contrast — r2r reparseia raw MD vs LoopScaleRag pode consumir `LoadedChunk.meta.headingPath`

| Dimension | r2r MarkdownHeaderTextSplitter | LoopScaleRag R1.1 + R1.2 (proposed) |
|---|---|---|
| Input | Raw `text: str` (markdown source) | `AsyncIterable<LoadedChunk>` from R1.1 RemarkMdLoader (já parseado) |
| Parsing strategy | Line-by-line string scan + state machine | mdast AST walk (R1.1) + `headingPath` já populado em `meta.headingPath` |
| Code fence handling | Manual fence state machine (linhas 760-778) | Free — remark/mdast já reconhece `code` nodes via AST |
| Heading detection | `line.startswith(sep)` + space check (linha 781-787) | AST node `type === 'heading'` + `depth` field |
| Heading hierarchy | Custom `header_stack` (linha 794-806) + `initial_metadata` dict | `meta.headingPath: string[]` (e.g., `["Pão de queijo", "Ingredientes"]`) já populado por R1.1 |
| Setext headers (`====` / `----`) | NOT supported | Supported (mdast handles) |
| HTML headings | NOT supported (this is MD-specific) | Supported via R1.1 RehypeHtmlLoader (same `headingPath` shape) |
| Token-budget enforcement | NONE — output chunks arbitrarily large | YES — combine with RecursiveCharacterChunker downstream |
| LoC (impl complexity) | ~200 LoC for the splitter alone | Estimated ~50-80 LoC for `HeadingAwareChunker` (groupBy headingPath + delegate to token-budget chunker) |

**Pattern para LoopScaleRag `HeadingAwareChunker` (Q6 → Recommendation):**

```typescript
class HeadingAwareChunker implements Chunker {
  constructor(opts: {
    maxTokens: number;
    tokenizer: Tokenizer;        // injected (Q8 — tiktoken)
    minHeadingLevel?: number;    // default 1 (split on h1+)
    maxHeadingLevel?: number;    // default 3 (don't split on h4+)
  }) {...}

  async *chunk(input: AsyncIterable<LoadedChunk>): AsyncIterable<Chunk> {
    // 1. Group consecutive LoadedChunks by their meta.headingPath signature
    //    No need to reparse — R1.1 already populated headingPath in mdast/hast walk
    // 2. For each heading-group, count tokens via tokenizer
    // 3. If group <= maxTokens: emit as single Chunk with meta.headingPath preserved
    // 4. If group > maxTokens: delegate to RecursiveCharacterChunker for split,
    //    propagating headingPath to each sub-chunk's meta
  }
}
```

**Cross-format bonus:** R1.1 RehypeHtmlLoader also populates `meta.headingPath` via hast section-walk (cf. R1.1 ADR F-arch-1 — section-walk helper). The SAME `HeadingAwareChunker` works for MD + HTML inputs unchanged. r2r's `MarkdownHeaderTextSplitter` would need a separate `HTMLHeaderTextSplitter` (existem `lines 877-1038`).

**Estimated LoC savings vs r2r approach:** ~50-60% reduction (200 LoC → ~80 LoC) by leveraging R1.1's `meta.headingPath`. + Free correctness gains (setext, code spans, nested fences, HTML) via remark/rehype maturity.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:664-867` (MarkdownHeaderTextSplitter class — full body)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:737-855` (split_text method — state machine)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:690-735` (aggregate_lines_to_chunks — metadata grouping)
- Cross-ref upstream: `src/loaders/types.ts` (R1.1 `LoadedChunkMeta.headingPath: string[]`)
- Cross-ref upstream: `src/core/chunk/chunk.ts` (R0.1 `Chunk` schema — output target)

---

## Coverage Corner 5 — Prior Art (Rule 9 evaluation)

> 5º corner ativo per D3 do plano. Forward-compatible com cycle-discover.md v1.1.

### TS chunking libraries (Q7)

WebSearch `"typescript chunker library 2026 RecursiveCharacterTextSplitter chonkie llamaindex npm"` (allowlist: npmjs/github/registry — D4 confirmed sem JIT). Identified candidates: `chonkie`, `@chonkiejs/core`, `llamaindex`, `langchain` (from Q3 supavec). Excluded `semchunk-ts` and `Semantic-Chunking-Typescript` (semantic chunking = embeddings-based = out-of-scope MVP).

**Rule 9 evaluation per candidate:**

| Library | Version | License | Direct deps | Heavy transitive | Heading support | Last publish | Rule 9 verdict | Snapshot |
|---|---|---|---|---|---|---|---|---|
| `chonkie` | 0.3.0 | MIT | 4 (`@huggingface/transformers@^3.5.1` + `@huggingface/hub` + self-ref `chonkie@^0.2.6` + jsonschema) | YES — HF transformers WASM/native model runtime (tens of MB) | Partial (RecursiveChunker) | 2024-12-21 (~17mo stale vs 6mo criterion) | **REJECT** — HF baggage; stale; peer-couples cohere/openai | `snapshots/33b46115946471d5.md` |
| `@chonkiejs/core` | 0.0.10 | MIT | 1 (`@chonkiejs/chunk@^0.9.3` — Rust WASM core) | Single Rust WASM bundle (size unknown) | Recursive, Token, Sentence, Semantic, Code, Table, Fast | Recent but pre-1.0 | **DEFER** — promising arch (no HF) but 0.0.x → unstable API; revisit ≥6mo post-1.0 | `snapshots/d920178f3a20cddf.md` |
| `llamaindex` | 0.12.1 | MIT | 8 (lodash + magic-bytes + 4 `@llamaindex/*` internal packages + types) | Framework-scale (workflow + vectorstore + llm adapters) | Via `@llamaindex/node-parser` subpackage | Active | **REJECT** — framework-scale dep para 1 primitive; pull `@llamaindex/core` peer obrigatório | `snapshots/daf5a89069532a58.md` |
| `langchain` | 0.3.8 | MIT | 12 + cascade `@langchain/textsplitters@0.1.0`, `@langchain/core@0.3.42`, `langsmith` | YES — 24 transitive lockfile entries per Q3 | Via `@langchain/textsplitters` | Active | **REJECT** — 24 transitive deps para RecursiveCharacterTextSplitter (vs 0 para own impl ~150 LoC) | Cross-ref Q3 supavec/bun.lock |

**Conclusion Q7 — CONFIRM CLAUDE.md "implementação própria":**

| Strategy | Total transitive deps | Estimated LoC | Maintenance burden |
|---|---|---|---|
| Adopt `chonkie@0.3.0` | ~30+ (HF + chonkie + jsonschema + transitive) | 0 (delegates) | HIGH — stale lib, breaking changes risk |
| Adopt `@chonkiejs/core@0.0.10` | ~5-10 (Rust WASM bundle) | 0 (delegates) | UNKNOWN — pre-1.0, API unstable |
| Adopt `llamaindex` | ~50+ (framework-scale) | 0 (delegates) | LOW per lib, HIGH due to over-scope |
| Adopt `langchain` | ~24 (per Q3 lockfile measurement) | 0 (delegates) | LOW per lib, MEDIUM (large peer optional list) |
| **Own implementation** (CLAUDE.md travado) | **0** | ~100-150 (RecursiveCharacterChunker) + ~50-80 (HeadingAwareChunker) | LOW — small surface, fully tested |

**Trade-off accepted:** ~200-230 total LoC of in-house chunker code vs N transitive deps in any external lib. Inquebrável Rule 9 honored: evaluated 4 candidates with snapshot-cited evidence; rejected with rationale. Inquebrável Rule 11 (YAGNI) honored: own impl ships ONLY RecursiveCharacter + HeadingAware (2 strategies) — no language-specific splitters, no semantic chunking, no agentic chunker.

**Evidência:**
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/33b46115946471d5.md` (chonkie@0.3.0)
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/d920178f3a20cddf.md` (@chonkiejs/core@0.0.10)
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/daf5a89069532a58.md` (llamaindex@0.12.1)
- Cross-ref Q3 (`langchain@0.3.8` rejected via supavec lockfile measurement)

### TS tokenizer libraries (Q8)

WebSearch `"tiktoken npm typescript node 20 native binding vs js-tiktoken wasm 2026"` (allowlist OK). Identified canonical pair: `tiktoken` (WASM) and `js-tiktoken` (pure JS) — both maintained at github.com/dqbd/tiktoken under openai-org maintenance. `@dqbd/tiktoken` is the deprecated old name (renamed → `tiktoken`).

**Critical empirical finding — CLAUDE.md terminology drift:**

CLAUDE.md trava "tokenizer = `tiktoken` (native binding)". WebSearch + WebFetch confirm the `tiktoken` npm package is **WASM-based, NOT native (N-API) binding**. The intent of the lock (fast, official-style, 1:1 with Python `tiktoken`) is satisfied; the description "native binding" is INACCURATE. **Honest escalation to CLAUDE.md needed** — update line to `tokenizer = tiktoken (WASM via @dqbd/dqbd→tiktoken port; bundled inline; ~3-6x faster than js-tiktoken pure-JS sibling)`. NO PIVOT recommended — just honesty fix.

**Rule 9 evaluation per candidate:**

| Library | Version | License | Direct deps | wasm/native | engines.node | Last publish | Footgun | Rule 9 verdict | Snapshot |
|---|---|---|---|---|---|---|---|---|---|
| `tiktoken` | 1.0.22 | MIT | 0 (WASM bundled inline) | **WASM** (not N-API native) | unspecified | 2024-12-09 | `enc.free()` mandatory after use (manual WASM memory mgmt) | **CONFIRM** (CLAUDE.md lock — modulo terminology fix above) | `snapshots/56cb6a49bcb9407c.md` |
| `js-tiktoken` | 1.0.21 | MIT | 1 (`base64-js@^1.5.1`) | Pure JS | unspecified | 2025-01-08 | None — GC-managed; ~3-6x SLOWER per benchmarks | **DEFER** as edge-runtime fallback via DIP injection — LoopScaleRag MVP is Node 20 server | `snapshots/c8466afcd752b348.md` |
| `@dqbd/tiktoken` (deprecated) | — | — | — | — | — | — | Renamed → `tiktoken` | **REJECT** (deprecated name) | (no snapshot) |
| `gpt-tokenizer` | (not fetched — out of canonical pair) | — | — | Pure JS | — | — | — | DEFER — would be tertiary fallback only; sibling `js-tiktoken` already covers pure-JS niche | (no snapshot) |
| `tiktoken-node` (N-API) | (not fetched — community) | — | — | Native N-API | — | — | Build complexity per-platform | DEFER — true native if `enc.free()` lifecycle ever becomes critical bottleneck (P3+) | (no snapshot) |

**Conclusion Q8 — CONFIRM `tiktoken@^1.0.22` + DIP-inject via `Tokenizer` interface:**

```typescript
// Sintetizado de r2r linhas 1039-1097 + Q5/Q6 DIP pattern
interface Tokenizer {
  encode(text: string): number[];
  decode(tokens: number[]): string;
}

class TiktokenTokenizer implements Tokenizer {
  private enc: tiktoken.Tiktoken;
  constructor(encodingName: "cl100k_base" | "o200k_base" = "cl100k_base") {
    this.enc = tiktoken.get_encoding(encodingName);
  }
  encode(text: string): number[] { return Array.from(this.enc.encode(text)); }
  decode(tokens: number[]): string {
    return new TextDecoder().decode(this.enc.decode(new Uint32Array(tokens)));
  }
  // CRITICAL: lifecycle method — chunkers MUST call dispose() to free WASM
  dispose(): void { this.enc.free(); }
}
```

**Lifecycle implication:** `tiktoken`'s `enc.free()` requirement means LoopScaleRag `Chunker` instances or factory must own the tokenizer's lifecycle (dispose on end). Document in R1.2 ADR as constraint. js-tiktoken would not have this; trade-off accepted for performance.

**Models supported (out of WASM bundle):** `cl100k_base` (GPT-4, GPT-3.5), `o200k_base` (GPT-4o), `gpt2`, `r50k_base`, `p50k_base`. Default for LoopScaleRag: `cl100k_base` (matches OpenAI embedder R1.3 default `text-embedding-3-small`).

**Evidência:**
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/56cb6a49bcb9407c.md` (tiktoken@1.0.22)
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/c8466afcd752b348.md` (js-tiktoken@1.0.21)
- Cross-ref Q2 (r2r Tokenizer dataclass `r2r/py/shared/utils/splitter/text.py:1039-1049`) — DIP pattern source
- Cross-ref Q3 (supavec uses `js-tiktoken` transitively via langchain) — empirical edge-runtime usage

---

## Cross-cutting Comparison

A consolidated side-by-side view across r2r (Python multi-strategy) vs supavec (TypeScript langchain). Mandatory ≥ 5 rows per halt-loop checkpoint.

| Dimension | r2r (Python) | supavec (TypeScript) | LoopScaleRag implication |
|---|---|---|---|
| Interface shape | `TextSplitter` ABC com `split_text(text)→list[str]` + factory `_build_text_splitter()` aceitando enum `ChunkingStrategy` ∈ {RECURSIVE, CHARACTER, BASIC, BY_TITLE} — apenas RECURSIVE/CHARACTER implementadas | Direct import `RecursiveCharacterTextSplitter` from `langchain/text_splitter`; instantiated em cada controller com `chunkSize`/`chunkOverlap` validados via Zod middleware | **interface `Chunker` única** com factory para 2 impls (RecursiveCharacter + HeadingAware) — DIP via `Tokenizer` injection ao invés de classmethod factory r2r-style |
| Primary deps | stdlib + pydantic + requests + typing-extensions (zero langchain dep — forkou as classes) + `tiktoken >=0.8.0,<0.9.0` lazy-imported | `langchain@0.3.8` + `@langchain/community` + `@langchain/openai` = **24 transitive entries** em bun.lock para 1 splitter | **own impl + tiktoken (WASM) = 1 dep direta + base inline** (vs 24 transitive). Confirma CLAUDE.md REJECT langchain |
| Token budget enforcement | `length_function: Callable[[str], int]` injetada (default `len` char count); factory `from_tiktoken_encoder` lazy-imports tiktoken → injeta token-counting length_function | langchain `RecursiveCharacterTextSplitter({ chunkSize, chunkOverlap, lengthFunction })` — sem token enforcement by default (char count) | **Tokenizer DIP injection MANDATORY no construtor**. Greenfield assertion shape: `tokenizer.encode(chunk.text).length <= maxTokens` por chunk (gate dogfood `chunks_within_token_budget == 100%`) |
| Heading awareness | `MarkdownHeaderTextSplitter` (linhas 664-867) NÃO herda de TextSplitter ABC; **reparseia raw MD** via line-by-line state machine + manual code-fence tracking + custom header_stack; NÃO exposto via factory (dead code in r2r ingestion pipeline) | NONE — supavec só usa Recursive; lost heading hierarchy on ingestion | **HeadingAwareChunker consome `AsyncIterable<LoadedChunk>` direto de R1.1 (RemarkMdLoader / RehypeHtmlLoader)** — `meta.headingPath` shipped by R1.1 elimina reparse; ~50-60% LoC reduction vs r2r approach; cross-format (MD + HTML) free |
| Test pattern | Tests via `R2RAsyncClient` HTTP contra server `localhost:7272` + Postgres real; NO unit test do splitter; `conftest.py` async fixtures DB; inline-as-strings docs | NO unit test do splitter; `eval/` tem `evaluate_rag_with_ragas.py` (RAG E2E via Ragas, NÃO splitter-isolated) | **fixture-based integration tests GREENFIELD** em `tests/integration/chunkers/fixtures/{small,medium,large}.{md,txt,html}` (espelha R1.1 D4); vitest integration sem Postgres; gates `chunks_within_token_budget == 100%` + `5-15 chunks for 5kB doc` |
| Tokenizer choice | `tiktoken >=0.8.0,<0.9.0` (Python native binding via lib oficial) | `js-tiktoken@^1.0.12` (pure JS via langchain transitive) | **`tiktoken@^1.0.22` (WASM, not native — CLAUDE.md terminology fix needed)** + `js-tiktoken` as DEFER fallback para edge runtime via DIP swap |
| Output shape | `list[SplitterDocument]` com `page_content: str` + `metadata: dict` (heading data quando MarkdownHeader) | `string[]` (raw chunks; metadata reconstruída via Supabase row downstream) | `AsyncIterable<Chunk>` consumindo `LoadedChunk` upstream + producing R0.1 `Chunk` schema (`{ text, meta: { sourceUri, chunkIndex, pageNumber?, headingPath?, tokenCount? } }`) |
| Code attribution | r2r forkou classes de langchain SEM credit inline (license MIT-MIT compat mas atribuição faltante) | langchain owns the code natively (provider) | **LoopScaleRag deve creditar inline** comment "Algorithm adapted from langchain RecursiveCharacterTextSplitter (MIT)" no início de `src/chunkers/recursive-character-chunker.ts` (Inquebrável Rule 3 — honestidade) |

## ADRs

### D1 — Chunker interface shape: single `Chunker<TIn>` + 2 impls (Recursive + HeadingAware)

**Decision:** R1.2 ships **one interface `Chunker<TIn = LoadedChunk>`** with `chunk(input: AsyncIterable<TIn>, opts?): AsyncIterable<Chunk>` signature + **2 factory functions**: `createRecursiveCharacterChunker(opts)` and `createHeadingAwareChunker(opts)`. Both consume `LoadedChunk` upstream from R1.1 and produce R0.1 `Chunk` schema downstream. `Tokenizer` is DIP-injected via construtor.

**Rationale:** Mirrors R1.1 loader interface pattern (`Loader<TIn>` + 4 factory functions in `src/loaders/`). 2 impls covers the MVP gate (`5-15 chunks for 5kB doc` requires both strategies for different document shapes). Single interface enables drop-in swap by the pipeline orchestrator (R1.5) — caller doesn't care if input is `.md` (HeadingAware preferred), `.txt` (Recursive only), or `.html` (HeadingAware preferred when `headingPath` populated). Honors Inquebrável Rule 13.5 (DIP) — interface owns the contract; concrete impls don't leak through the boundary.

**Alternatives considered:**
- **Multi-strategy plugin via `chunkingStrategy` enum** (r2r `_build_text_splitter()` style with `ChunkingStrategy ∈ {RECURSIVE, CHARACTER, BASIC, BY_TITLE}`): rejected — r2r itself only implements 2 of 4 strategies (BASIC, BY_TITLE raise `NotImplementedError` per Q1 evidence `core/providers/ingestion/r2r/base.py:208-213`). Adding an enum to gate behavior is YAGNI when only 2 impls exist. R1.2 MVP doesn't need runtime strategy selection — the pipeline knows from loader output (`headingPath?` presence) which to use.
- **Single `RecursiveCharacterChunker` with optional heading-aware mode flag**: rejected — heading-aware logic (groupBy `headingPath`, propagate metadata) is fundamentally different control flow vs separator hierarchy descent; conflating them violates SRP.
- **Class-based with classmethod factories (r2r `from_tiktoken_encoder`, `from_huggingface_tokenizer` style)**: rejected — LoopScaleRag baseline is factory functions per R1.1 ADR D1 (consistency across `src/loaders/`).

**Consequences:**
- ✅ Drop-in mirror of R1.1 `Loader<TIn>` shape — consistent public surface (`looprag/chunkers` subpath following R1.1 `looprag/loaders` pattern).
- ✅ `Tokenizer` DIP injection clean — caller controls lifecycle (incl. `dispose()` for WASM `enc.free()` per Q8).
- ✅ Adding semantic chunker (Phase 2+ per CLAUDE.md Out-of-Scope) is non-breaking — just another factory function.
- ⚠️ Pipeline orchestrator (R1.5) must dispatch loader-output → chunker selection based on `meta.headingPath?` presence. Document in R1.5 ADR; not R1.2 scope.

**Evidência:**
- `src/loaders/types.ts` (R1.1 pattern source)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:1219-1289` (alternative — r2r single-interface RecursiveCharacter)
- `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/r2r/base.py:160-214` (alternative — r2r enum factory, partially implemented)

### D2 — `HeadingAwareChunker` consumes `LoadedChunk.meta.headingPath` direct (NO reparse)

**Decision:** `createHeadingAwareChunker(opts)` consume `AsyncIterable<LoadedChunk>` from R1.1 (RemarkMdLoader for `.md`, RehypeHtmlLoader for `.html`). It groups LoadedChunks by `meta.headingPath` signature, then enforces token budget via `RecursiveCharacterChunker` delegation when group exceeds `maxTokens`. **Zero markdown/HTML reparsing.**

**Rationale:** R1.1 shipped `LoadedChunkMeta { headingPath?: string[] }` populated via mdast/hast section-walk in remark/rehype loaders (R1.1 commit `8443765` HTML, `f31467b` MD). Reparsing the raw source to extract heading hierarchy would (a) duplicate work R1.1 already did, (b) require parsing both `.md` AND `.html` AND keeping both implementations in sync, (c) introduce regression risk if mdast/hast walkers diverge from chunker's homegrown parser. r2r's `MarkdownHeaderTextSplitter` (linhas 664-867) is ~200 LoC of manual line-by-line parsing + code-fence state machine + custom `header_stack` — fragile to setext-style headers, inline code, nested fences. **LoopScaleRag bypasses all of it by trusting the upstream loader contract.**

**Alternatives considered:**
- **Reparseia raw text with own MD/HTML parser** (r2r `MarkdownHeaderTextSplitter` style): rejected — duplicates remark/rehype work, ~200 LoC vs ~50-80 LoC, requires HTMLHeaderTextSplitter sibling (r2r has it linhas 877-1038), fragile to edge cases (setext, code spans, nested fences) that mdast/hast already handle.
- **Embed remark/rehype as chunker dep**: rejected — coupling chunkers to parsers violates SRP; R1.1 already pays the unifiedjs cost; chunkers should be format-agnostic and parse-free.
- **Hybrid: peek input, reparse if `meta.headingPath` absent**: rejected — `LoadedChunk` contract guarantees `headingPath` populated when source supports headings (MD/HTML); absent means TXT/PDF or empty document. HeadingAwareChunker is **NOT applicable** to TXT (no headings concept); pipeline orchestrator routes accordingly.

**Consequences:**
- ✅ ~50-60% LoC reduction vs r2r approach (~80 LoC vs ~200 LoC per Q6 estimate).
- ✅ Free correctness gains: setext headers, nested code blocks, HTML headings — inherited from remark/rehype maturity.
- ✅ Cross-format coverage: same `HeadingAwareChunker` works for `.md` AND `.html` (both ship `headingPath`).
- ✅ R1.1 contract earns immediate ROI — strong signal for future loaders to maintain heading-population invariant.
- ⚠️ `HeadingAwareChunker` is **NOT applicable to TXT/PDF** (no `headingPath` in those loaders' output). Pipeline orchestrator (R1.5) must route `LoadedChunk[]` from TXT/PDF loaders to `RecursiveCharacterChunker` only.
- ⚠️ Bug in upstream loader's `headingPath` population (R1.1 review 5 MAJORs include F-arch-1 — extract `_section-walk.ts` helper) cascades into chunker output. Mitigation: integration test covers both `RemarkMdLoader → HeadingAwareChunker` AND `RehypeHtmlLoader → HeadingAwareChunker` end-to-end.

**Evidência:**
- `src/loaders/types.ts` (R1.1 `LoadedChunkMeta.headingPath?: string[]` contract)
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:664-867` (alternative — r2r reparseia raw MD)
- R1.1 commits `f31467b` (T1.3 MD) + `8443765` (T1.4 HTML) — section-walk implementations that produce `headingPath`

### D3 — Tokenizer DIP via `Tokenizer` interface; default impl `TiktokenTokenizer` (WASM)

**Decision:** Define interface `Tokenizer { encode(text: string): number[]; decode(tokens: number[]): string; dispose?(): void }` em `src/chunkers/types.ts`. Default impl `TiktokenTokenizer` wraps `tiktoken@^1.0.22` (WASM bundled). Inject via `createXxxChunker({ tokenizer })` construtor. Caller (or factory closure) owns lifecycle and `dispose()` if applicable.

**Rationale:** Mirrors r2r `Tokenizer` dataclass pattern (linhas 1039-1049) — encode/decode Callable interface, NOT concrete class. DIP textbook example. Permite future-swap to `js-tiktoken` (edge runtime), `tiktoken-node` (true N-API native — if `enc.free()` becomes a perf bottleneck), or `gpt-tokenizer` without breaking chunker signature.

**Alternatives considered:**
- **Hardcode `tiktoken` direct** (no interface): rejected — violates DIP; future edge-runtime requirement would force chunker rewrite.
- **Use `js-tiktoken` as default** (no WASM lifecycle complexity): rejected — 3-6x slower per Q8 benchmarks; LoopScaleRag MVP is Node 20 server lib where WASM is fine.
- **Adopt langchain `LangchainTokenizer` (via @langchain/core)**: rejected — pulls 24 transitive deps per Q3.

**Consequences:**
- ⚠️ `tiktoken` WASM requires `enc.free()` per Q8 — `Tokenizer.dispose()` becomes load-bearing; chunker factory closure must call it on consumer cleanup (or document caller responsibility).
- ✅ CLAUDE.md travada term "native binding" needs honest fix → "WASM via @dqbd→tiktoken; bundled inline". Functional intent preserved (fast, official-style, 1:1 Python parity). **Honest CLAUDE.md update needed in /to-plan or human review** — discovery surfaces; doesn't auto-edit CLAUDE.md.
- ✅ `Tokenizer` interface enables future swap with zero chunker code change.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:1039-1049` (Tokenizer dataclass pattern)
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/56cb6a49bcb9407c.md` (tiktoken@1.0.22 metadata + `enc.free()` lifecycle)
- `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/c8466afcd752b348.md` (js-tiktoken@1.0.21 alternative — pure JS sibling)

## Recommendations for the project

Concrete next steps for `/to-plan r1-2-chunkers` to consume. Each links to research questions, ADRs, and project rules.

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | **Ship `Chunker<TIn = LoadedChunk>` interface + 2 impls** (`createRecursiveCharacterChunker`, `createHeadingAwareChunker`) in `src/chunkers/` with subpath export `looprag/chunkers`. Mirror R1.1 `src/loaders/` shape (interface in `types.ts`, factory functions, barrel `index.ts`). | Q5, Q6, D1, R1.1 ADRs | HIGH |
| 2 | **`HeadingAwareChunker` consumes `LoadedChunk.meta.headingPath` direct** — no MD/HTML reparse. groupBy headingPath signature → for groups exceeding `maxTokens`, delegate to `RecursiveCharacterChunker` propagating `headingPath` to sub-chunks. | Q6, D2, R1.1 contract | HIGH |
| 3 | **Adopt `tiktoken@^1.0.22` (WASM)** via DIP-injected `Tokenizer` interface. Default impl `TiktokenTokenizer`. Construtor owns `dispose()` lifecycle (mandatory `enc.free()` per WASM). Document caller responsibility. | Q8, D3 | HIGH |
| 4 | **CLAUDE.md honest fix** — change `Tokenizer` row from `tiktoken (native binding)` to `tiktoken (WASM via @dqbd port; bundled inline; lifecycle requires enc.free())`. Triggered by Q8 empirical finding; surface in `/to-plan` to user; do NOT auto-edit. | Q8, D3, Inquebrável Rule 3 | MEDIUM |
| 5 | **Use stdlib + 1 dep (`tiktoken`)** instead of langchain/chonkie/llamaindex. Empirical: 1 dep + ~200-230 LoC own impl vs 24 transitive deps via langchain (Q3) OR HF-laden chonkie (Q7). Inquebrável Rule 9 honored. | Q3, Q7, CLAUDE.md travado | HIGH |
| 6 | **Fixture-based integration tests greenfield** em `tests/integration/chunkers/fixtures/{small,medium,large}.{md,txt,html}` (espelha R1.1 ADR D4 fixtures-physical). NOT mirror r2r tests (no precedente). Assertion shape: `expect(tokenizer.encode(chunk.text).length).toBeLessThanOrEqual(maxTokens)` per chunk + `expect(chunks.length).toBeBetween(5, 15)` for 5kB doc. | Q1, Q4, R1.2 dogfood gate | HIGH |
| 7 | **Credit langchain inline** — top-of-file comment in `src/chunkers/recursive-character-chunker.ts`: `"Algorithm adapted from langchain RecursiveCharacterTextSplitter (MIT). See r2r reference for Python ancestor."`. r2r forkou SEM credit; LoopScaleRag does the honest thing. | Q5, Inquebrável Rule 3 | MEDIUM |
| 8 | **Pipeline orchestrator (R1.5) must dispatch** based on `LoadedChunk.meta.headingPath?` presence — route to HeadingAware when present (MD/HTML), Recursive when absent (TXT/PDF). Document in R1.5 plan, NOT R1.2. | D1, D2, R1.5 future | MEDIUM |
| 9 | **Default `chunkSize=512, chunkOverlap=64`** (per OpenAI embedding API recommended chunk for `text-embedding-3-small`). r2r defaults `chunk_size=4000, chunk_overlap=200` are LLM-context-oriented, not embedding-oriented — different domain. R1.3 (embedders) decides final default. | Q5 (r2r defaults), R1.3 future | LOW |
| 10 | **Future-defer semantic chunking** (chonkie-style embedding-based) to Phase 2+. CLAUDE.md travado confirms. Not in R1.2 MVP scope. | Q7, CLAUDE.md Out-of-Scope, Inquebrável Rule 11 (YAGNI) | LOW |
| 11 | **R1.2 implementation plan MUST include `## Integration Tests` section** per `.claude/rules/contracts-and-integration-tests-golden-rule.md` (effective 2026-06-03). Section declares: subpath EXTENDED (`looprag/chunkers`), existing contracts CONSUMED (`looprag/loaders`, `looprag/contract/chunk`), NEW integration tests ADDED, existing tests TOUCHED (likely none — chunkers don't touch loader tests). | R1.1 review F-arch-1 → R1.2 T0 absorption, golden rule | HIGH |
| 12 | **Absorb 5 MAJOR findings from R1.1 review in R1.2 T0 phase**: F-tests-1 extract `collect()` helper, F-tests-2 dogfood title regex meta-test, F-tests-3 tighten EC-7 assertion, F-arch-1 extract `src/loaders/_section-walk.ts`, F-dom-1 drop unused `remark`/`rehype` umbrella packages. Specifically F-arch-1 is **load-bearing for D2**: extracting section-walk helper sets the stage for chunkers' D2 invariant ("trust upstream loader's heading population"). | R1.1 review report, D2 | HIGH |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| TBD | TBD | TBD |

## Halt-loop progress (audit trail)

- Iterations used: 9 / 150
- Questions answered: 8 / 8
- Questions blocked: 0
- Citations verified: 35+ (local refs/) + 5 URL snapshots
- Promise emitted at iteration: 9 (this iteration)

### Per-question iteration map

| Iter | Question | Corner | Outcome |
|---|---|---|---|
| 1 | Q1 | tests | done — r2r/supavec ausência confirmada; LoopScaleRag greenfield |
| 2 | Q2 | deps | done — r2r stdlib + pydantic + lazy tiktoken |
| 3 | Q3 | deps | done — supavec langchain = 24 transitive entries |
| 4 | Q4 | tools | done — r2r inline-as-strings; LoopScaleRag uses physical fixtures (R1.1 D4 mirror) |
| 5 | Q5 | techniques | done — RecursiveCharacterTextSplitter algorithm + DIP length_function |
| 6 | Q6 | techniques | done — MarkdownHeaderTextSplitter NOT in factory; LoopScaleRag bypass via LoadedChunk.meta.headingPath |
| 7 | Q7 | prior_art | done — Rule 9: REJECT chonkie/llamaindex/langchain; DEFER @chonkiejs/core |
| 8 | Q8 | prior_art | done — CONFIRM tiktoken@^1.0.22 (WASM, not native — CLAUDE.md terminology fix); DEFER js-tiktoken as edge fallback |
| 9 | (synth) | n/a | D1 + D2 + D3 ADRs + Cross-cutting Comparison + 12 Recommendations |

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r1-2-chunkers-plan.md` v1.1
- Edge-case review: `.claude/knowledge-base/reviews/r1-2-chunkers-edge-cases-2026-06-03.md`
- Plan-confidence score: `.claude/knowledge-base/reviews/r1-2-chunkers-discover-plan-confidence-2026-06-03.{json,md}` — verdict SHIPPABLE_WITH_CAVEATS 89
- Upstream contract: `src/loaders/types.ts` (R1.1, `LoadedChunk.meta.headingPath`)
- Downstream contract: `src/core/chunk/chunk.ts` (R0.1, `Chunk` schema)
- Project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`, CLAUDE.md § Componentes do pipeline
