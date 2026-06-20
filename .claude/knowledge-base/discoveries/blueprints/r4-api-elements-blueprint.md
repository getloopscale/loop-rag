# Blueprint: Structured document elements pipeline (extraction → persistence → API)

> **Version 1.0** — Synthesizes how `llama-index` (canonical node model with `start_char_idx`/`end_char_idx`, native markdown parser + pandas/lxml/unstructured relational element parsers) and `r2r` (DIP-swappable ingestion providers: native `core.parsers.*` vs external `unstructured` layout engine; integration-test patterns against a live API) model and persist structural document nodes, and validates against our own parsers (`unpdf`/pdfjs, `remark`/mdast, `rehype`/hast) whether structural-element + coordinate extraction is feasible **with zero new external-service dependency**. It locks the elements data model, the per-format extraction technique, and the read-only API surface for R4.1.7 elements (`GET /v1/documents/{id}/elements` + `GET /v1/elements/{id}`).

**Slug:** `r4-api-elements`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-elements-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-20 via `/discover-execute`
**Confidence verdict:** SHIPPABLE_WITH_CAVEATS (updated by `/discover-confidence`)

## Context

R4.1.7 chunks shipped; **elements is PENDENTE**. The `Element` discriminated union (6 kinds) lives at `packages/core/src/contract/element/element.ts:32-39` (text/title/table/figure/code/caption) and `ElementLocation` (bbox | char_index) at `packages/core/src/contract/element/location.ts:29-35`, but NOTHING produces or stores them. The contract's `baseElement` already carries `document_id`, `index`, `location`, `created_at` (`element.ts:12-18`) and `BoundingBoxLocation` declares `{page,x0,y0,x1,y1}` with no origin convention (`location.ts:3-10`). The central open question (Unbreakable Rule 9 + `rules/architecture.md` § DIP) is whether structural-element + coordinate extraction is feasible **natively** from the parsers already vendored, avoiding an external layout service (Unstructured.io / LlamaParse) that would add an API-key + network + cost dependency.

## Objective

Let the reader decide: the elements data model, the per-format extraction technique (native vs external), the persistence schema + ingest stage, and the read-only API surface — so `/to-plan` can write an implementable plan with no further research.

---

## Coverage Corner 1 — Integration Tests

### r2r (Q1)

r2r integration-tests chunk persistence + retrieval against a **live R2R server over HTTP** (not an in-process DB) — every test drives the public SDK and asserts on the round-tripped result.

- **Lifecycle pattern**: a `test_document` fixture creates a doc with chunks, `await asyncio.sleep(1)` to let async ingestion settle, lists the chunks, `yield`s them, then deletes the doc on teardown via `contextlib.suppress(R2RException)` — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:71-84`.
- **Cleanup fixture**: a `cleanup_documents` factory tracks created doc ids and deletes them all on teardown — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:277-290`. This is the "register-for-teardown" pattern (caller calls `cleanup_documents(doc_id)` inside the test).
- **Identity + ordering assertions**: `test_retrieve_chunk` asserts the retrieved id equals the requested id AND the text content survives the round trip — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:107-112`.
- **Pagination assertions**: `test_list_chunks_pagination` asserts `len(results)==2` per page across `offset=0/limit=2` then `offset=2/limit=2`, and that page-1 and page-2 id-sets do not intersect (no duplicates across pages) — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:209-224`. **Note:** r2r uses `offset/limit` pagination, NOT a cursor.
- **Multi-document scoping**: `test_list_chunks_with_multiple_documents` asserts total chunk count across docs and that every returned `chunk.document_id` belongs to a created doc — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:255-265`.
- **Authorization / cross-tenant 403**: `test_unauthorized_chunk_access` registers a second user, logs in, and asserts `retrieve_chunk` raises with `status_code == 403` — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:158-174`.
- **Not-found 404 after delete**: `test_delete_chunk` deletes then asserts `retrieve_chunk` raises `status_code == 404` — `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:133-139`.

| Test | Fixture | Assertion type | Citation |
|---|---|---|---|
| `test_create_and_list_chunks` | `cleanup_documents` | count (`len==2`) | `test_chunks.py:101` |
| `test_retrieve_chunk` | `test_document` | identity + text round-trip | `test_chunks.py:110-112` |
| `test_update_chunk` | `test_document` | mutated text + metadata | `test_chunks.py:123-124` |
| `test_delete_chunk` | `test_document` | success then 404 | `test_chunks.py:134-139` |
| `test_unauthorized_chunk_access` | `test_document` | cross-user 403 | `test_chunks.py:172-174` |
| `test_list_chunks_pagination` | inline | per-page count + no cross-page dup | `test_chunks.py:211-224` |
| `test_list_chunks_with_multiple_documents` | inline | total count + doc-id membership | `test_chunks.py:257-265` |

`test_ingestion.py` exists in the same dir (`.claude/knowledge-base/references/r2r/py/tests/integration/test_ingestion.py`) and follows the same live-server SDK style; the chunk lifecycle assertions above are the directly transferable pattern for our elements tests.

**Transfer to our project:** our chunks already use `createInMemoryChunksRepository().seed(...)` for fixtures (`packages/api/src/server/store/chunks-store.ts:46-55`), so our elements integration tests should seed an in-memory repo + assert the same five behaviors (count/identity/pagination-no-dup/404/cross-workspace-404) — but using our **cursor** model (Corner 4 / Q7), not r2r's offset/limit.

---

## Coverage Corner 2 — Dependencies

### llama-index node parsers (Q2)

llama-index's **markdown** parser is fully native; structural **table/element** recovery is where external deps enter (pandas for table→DataFrame, lxml for HTML tables, `unstructured` for ML layout, cloud REST for DashScope).

| Parser | Native / External | What it buys | Citation |
|---|---|---|---|
| `MarkdownNodeParser` (`file/markdown.py`) | **Native** (stdlib `re`) | header-stack splitting via `re.match(r"^(#+)\s(.*)", line)` — no third-party dep | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/file/markdown.py:3,67` |
| `md_to_df` (table → DataFrame) | **External** (`pandas`, lazy import) | turns a markdown table into a structured DataFrame | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/relational/utils.py:6-13` |
| `html_to_df` (HTML table → DataFrame) | **External** (`lxml` + `pandas`, lazy import) | XPath `//table` extraction | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/relational/utils.py:40-50` |
| `UnstructuredElementNodeParser` | **External** (`unstructured` + `lxml`) | ML layout/element partitioning | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/relational/unstructured_element.py` (raises ImportError if `unstructured`/`lxml` absent) |
| DashScope relational parser | **External (cloud REST)** — only `requests` | offloads layout to Alibaba DashScope HTTP API | `.claude/knowledge-base/references/llama-index/llama-index-integrations/node_parser/llama-index-node-parser-relational-dashscope/pyproject.toml:35-37` |

**Key finding (D3/D4 confirmation):** the *deterministic structural split* (markdown headers, code fences, tables-as-text) is native; only *ML layout recovery* and *cloud table-structure detection* require external deps. The DashScope `pyproject.toml` declares just `requests` + `llama-index-core` (`pyproject.toml:35-37`) — i.e. it is a thin cloud client; the heavy work is delegated off-box. This is exactly the dependency posture our native-first bias (ADR D3) avoids.

### r2r ingestion (Q3)

r2r's default ingestion is **native**; an external `unstructured` engine is offered as a DIP-swappable alternative behind the same ABC.

- **Provider ABC (the DIP seam)**: `IngestionProvider(Provider, ABC)` at `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/__init__.py:2-12` exports both `R2RIngestionProvider` and `UnstructuredIngestionProvider`.
- **Native default**: `R2RIngestionProvider` builds a `dict[DocumentType, AsyncParser]` from a static `DEFAULT_PARSERS` map (`from core import parsers`) — in-house `MDParser`/`HTMLParser`/`CSVParser`/`BasicPDFParser`/`DOCXParser`, no external layout engine — `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/r2r/base.py:6,40,117,126`.
- **External alternative**: `UnstructuredIngestionProvider` imports `from unstructured_client import UnstructuredClient` + `httpx`, and selects cloud vs local via `config.provider == "unstructured_api"` (requires `UNSTRUCTURED_API_KEY`) — `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/unstructured/base.py:10-11,86,143-159`.
- **Service depends on the interface, never the concrete**: `async for extraction in self.providers.ingestion.parse(...)` — `.claude/knowledge-base/references/r2r/py/core/main/services/ingestion_service.py:268`.
- **Config gate**: `IngestionConfig.supported_providers` is `["r2r", "unstructured_local", "unstructured_api"]`, validated at construction — `.claude/knowledge-base/references/r2r/py/shared/abstractions/document.py:336-342`.

**Transfer:** mirror this DIP shape — define an `ElementExtractor` interface in core domain (`rules/architecture.md` § DIP), ship the native per-format extractor as the default impl, and leave the external-layout path as a future swap-in without touching the ingest service. r2r's `IngestionMode` enum (`hi-res`/`ocr`/`fast`, `document.py:286-290`) is the precedent for a config-selected depth knob if we ever add ML layout.

---

## Coverage Corner 3 — Tools

### llama-index test fixtures (Q4)

All three element/node-parser test files use **inline strings** (no fixture files), and assert on node count + node text + metadata; only `test_markdown_element.py` asserts on character positions.

| File | Fixture style | Position/element assertion | Citation |
|---|---|---|---|
| `test_markdown.py` | inline markdown in `Document(text="""...""")` | `len(splits)==2`, `metadata == {"header_path": "/"}`, exact node text | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_markdown.py:21-24` |
| `test_html.py` | inline HTML in `Document(text="""...""")`; `@pytest.mark.xfail` when `bs4` missing | `len(splits)==1`, `metadata["tag"] == "h1"` | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_html.py:8,64-66` |
| `test_markdown_element.py` | inline markdown/HTML tables in `Document(text="""...""")` | `isinstance(nodes[1], IndexNode)` (element typing) + char-offset round-trip | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_markdown_element.py:41,2670` |

**The position-assertion idiom worth copying** (`test_start_end_char_idx`): it reconstructs the original substring from the offsets and asserts equality — `test_document.text[nodes[0].start_char_idx : nodes[0].end_char_idx] == "This is a test"` at `.claude/knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_markdown_element.py:2689`. The HTML-table variant (`test_extract_html_table`, line 2710) does the same slice-equality per node. This is the cleanest way to test our char_index extraction: assert `sourceText.slice(loc.start, loc.end) === element.text`.

**Transfer:** shape our element extractor unit tests as inline-string fixtures + substring-reconstruction assertions for char_index, and node-typing assertions for the discriminated `kind`. Mark format tests that need an absent dep `it.skip`/`xfail`-style (mirrors `test_html.py:8`).

---

## Coverage Corner 4 — Techniques

### Technique 1 — Node/element data model with offsets + relationships (Q5)

| Project | Approach | Citation |
|---|---|---|
| llama-index | `BaseNode` carries `id_`, `metadata`, `relationships` (`Dict[NodeRelationship, RelatedNodeType]`); `TextNode` adds `text`, `start_char_idx`, `end_char_idx`; `get_node_info()` returns `{"start","end"}` | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py:275-308,765,782-787,837` |
| llama-index | `NodeRelationship` enum: `SOURCE/PREVIOUS/NEXT/PARENT/CHILD` (doc lineage + sibling order + hierarchy) | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py:207,220-224` |
| llama-index | `IndexNode(TextNode)` is the element subtype used for tables/figures (interleaved with `TextNode`) | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py:948` |
| llama-index | `Document(Node)` = top-level container | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py:1097` |
| r2r | **No first-class structural-element abstraction** — only chunk-shaped: `UnprocessedChunk`/`DocumentChunk`/`RawChunk` carry `text` + `metadata`, no `start_char_idx`/`bbox`/`kind` | `.claude/knowledge-base/references/r2r/py/shared/abstractions/document.py:253-283` |

**EC-1 halt-loop checkpoint result: r2r half of Q5 is BLOCKED** — `document.py` models chunks (`text` + `metadata` only, `document.py:253-283`), NOT structural elements with positions or a `kind` discriminator. Per the plan's EC-1 directive, we do NOT invent an r2r element model; the element model is sourced entirely from llama-index `schema.py`.

**Field mapping — llama-index → our contract:**

| llama-index field | Our `Element`/`ElementLocation` field | Notes |
|---|---|---|
| `TextNode.text` (`schema.py:778`) | `text` on text/title/code/caption kinds (`element.ts:20,21,29,30`) | direct |
| `TextNode.start_char_idx`/`end_char_idx` (`schema.py:782-785`) | `CharacterIndexLocation.start`/`.end` (`location.ts:13-17`) | direct; our `end >= start` refine (`location.ts:19-22`) mirrors their slice semantics |
| `IndexNode` element typing (`schema.py:948`) | discriminator `kind` (`element.ts:32`) | their interleaved TextNode/IndexNode ≈ our 6-kind union |
| `NodeRelationship.NEXT/PREVIOUS` (`schema.py:222,221`) | `index: number` ordering (`element.ts:15`) | we model order as an int index, not a linked list (simpler — KISS) |
| `NodeRelationship.SOURCE` (`schema.py:220`) | `document_id` (`element.ts:14`) | direct |
| `metadata` (`schema.py:289`) | (no generic metadata bag on `Element`) | **gap** — our contract has no free-form metadata; per-kind fields only (`table.rows`, `code.language`). Acceptable for MVP. |
| (no analog) | `BoundingBoxLocation {page,x0,y0,x1,y1}` (`location.ts:3-10`) | llama-index core has no bbox; PDF coords are our native add (Q6) |

### Technique 2 — Native coordinate/offset extraction without a new external dep (Q6)

Per-format native-feasibility verdict (this is the load-bearing Q6 deliverable):

| Format | Verdict | Native technique | Citation |
|---|---|---|---|
| **PDF bbox** | **FEASIBLE** | `unpdf@1.6.2` already re-exports `extractTextItems` + `getDocumentProxy` + `getResolvedPDFJS`; `extractTextItems` returns `{ totalPages, items: StructuredTextItem[][] }` and each `StructuredTextItem` exposes `str,x,y,width,height,fontSize,fontFamily,dir,hasEOL` | `node_modules/.pnpm/unpdf@1.6.2/node_modules/unpdf/dist/index.d.mts:103-126,168-169,181` |
| **Markdown char_index** | **FEASIBLE** | `remark-parse` produces an mdast `Root`; mdast nodes carry `position.start.offset`/`end.offset`. Current loader discards them (uses `nodeToText` only) — minimal change is to read `node.position` instead of dropping it | `packages/core/src/domain/loaders/remark-md-loader.ts:42-65` (parse + node walk; positions not yet read) |
| **HTML char_index** | **FEASIBLE** | `rehype-parse` produces a hast `Root`; hast element/text nodes carry `position.start.offset`/`end.offset` from parse5. Current loader recurses children via `walk()` but only extracts text — positions are available on the same nodes | `packages/core/src/domain/loaders/rehype-html-loader.ts:45-81` |
| **PDF raster figure/caption + ML table-structure** | **DEFERRED** (ADR D4) | requires an ML/external layout model (the path llama-index delegates to DashScope cloud) | `.claude/knowledge-base/references/llama-index/llama-index-integrations/node_parser/llama-index-node-parser-relational-dashscope/pyproject.toml:35-37` |

**PDF bbox detail (D5):** `StructuredTextItem.x`/`.y` are documented as **PDF coordinate space, origin bottom-left** (`index.d.mts:106-109`), with `width`/`height` in device space (`index.d.mts:110-113`). Our `BoundingBoxLocation` (`location.ts:3-10`) declares no origin, so per ADR D5 the extractor MUST flip y to **top-left / y-down** using the page height (from the pdfjs page viewport reachable via `getDocumentProxy` → `getResolvedPDFJS`, `index.d.mts:168-169`): `x0 = item.x`, `y0 = pageHeight - (item.y + item.height)`, `x1 = item.x + item.width`, `y1 = pageHeight - item.y`, `page` 1-indexed. Title/text elements are formed by clustering adjacent items (line breaks via `hasEOL`, `index.d.mts:121`).

**Markdown/HTML char_index detail:** both loaders today funnel everything through `createSectionWalker` which emits chunks keyed by `headingPath` + a monotonic `chunkIndex` and explicitly drops positions (`packages/core/src/domain/loaders/_section-walk.ts:54-68`). The native unlock is to capture `node.position.start.offset`/`end.offset` on the mdast/hast node before text extraction — no new dependency, since `remark-parse`/`rehype-parse` populate `position` by default. Element `kind` derivation is also native: mdast `heading` → `title` (+ `depth`→`level`), `code` → `code` (+ `lang`→`language`), `table` → `table`, `image` → `figure`(+caption); hast `<h1..h6>` → `title`, `<pre><code>` → `code`, `<table>` → `table`, `<img>` → `figure`. The markdown loader already branches on `child.type === 'heading'` (`packages/core/src/domain/loaders/remark-md-loader.ts:55`) and HTML on `HEADING_TAGS` (`packages/core/src/domain/loaders/rehype-html-loader.ts:62`), so the kind-dispatch skeleton exists.

### Technique 3 — Read-only API + persistence surface to mirror (Q7)

Our existing chunks slice is the exact template for elements. Mirror it 1:1.

| Aspect | chunks implementation | Citation | elements mirror |
|---|---|---|---|
| Route registration (register-only, ADR D1) | `createRoute({...})` defs registered via `app.openAPIRegistry.registerPath(...)`, handlers wired as plain `app.get()` | `packages/api/src/server/handlers/chunks.ts:36,61,93-94` | `GET /v1/documents/{doc_id}/elements`, `GET /v1/elements/{id}` |
| List route shape | `path: '/v1/documents/{doc_id}/chunks'`, `security: [{ bearerAuth: [] }]`, query `{limit?, cursor?}` | `packages/api/src/server/handlers/chunks.ts:37-43` | identical with `elements` |
| Response envelope | `{ items: ChunkResponseSchema[], next_cursor: number|null }` | `packages/api/src/server/handlers/chunks.ts:49-52` | `{ items: ElementResponseSchema[], next_cursor }` |
| Cursor pagination | cursor is the integer `index`; parse with `Number.parseInt`, 422 on non-finite | `packages/api/src/server/handlers/chunks.ts:99-103` | identical — `Element.index` (`element.ts:15`) is the cursor key |
| Document-ownership 404 gate (workspace isolation) | `documentsRepo.get(getPrincipal(c).workspaceId, docId)`; 404 if undefined — elements have no own `workspace_id`, they inherit from parent doc | `packages/api/src/server/handlers/chunks.ts:104-108,119-124` | identical gate on the parent document |
| Single-get 404 | `repository.getById(id)` → 404 `{error, id}` if null, then re-verify parent doc in workspace | `packages/api/src/server/handlers/chunks.ts:113-124` | identical |
| Store interface (read-only, ADR D1) | `listByDocumentId(docId, {limit,cursor})` + `getById(id)` + `deleteByDocumentId(docId)` | `packages/api/src/server/store/chunks-store.ts:35-43` | same trio for `ElementsRepository` |
| Cursor algorithm | sort by `index`; `findIndex(c => c.index > cursor)`; `next_cursor = page.length===limit ? last.index : null` | `packages/api/src/server/store/chunks-store.ts:57-72` | identical over `Element.index` |
| Test seed hook | `createInMemoryChunksRepository().seed(chunk)` | `packages/api/src/server/store/chunks-store.ts:46-55` | `createInMemoryElementsRepository().seed(element)` |

**Cross-ref to r2r SDK read shape:** the r2r chunks read SDK is at `.claude/knowledge-base/references/r2r/py/sdk/sync_methods/chunks.py` (the `list`/`retrieve` read methods the integration tests in Q1 exercise) — it uses `offset/limit`, confirming our **cursor** model is a deliberate divergence (EC-1, keyed on the unique `(document_id, index)` index per `chunks-store.ts:7-9`).

---

## Cross-cutting Comparison

| Dimension | llama-index | r2r |
|---|---|---|
| Integration-test style | inline-string node-parser unit tests w/ char-offset round-trip (`tests/node_parser/test_markdown_element.py:2689`) | live-server SDK integration tests w/ create→sleep→list→assert→teardown (`py/tests/integration/test_chunks.py:71-84`) |
| Primary deps | native `re` for markdown (`node_parser/file/markdown.py:3`); `pandas`/`lxml`/`unstructured`/cloud for relational tables (`node_parser/relational/utils.py:6-50`) | native `core.parsers.*` default (`providers/ingestion/r2r/base.py:40`); `unstructured_client`+`httpx` as DIP swap (`providers/ingestion/unstructured/base.py:10-11`) |
| Element model | `BaseNode`+`TextNode` w/ `start_char_idx`/`end_char_idx`/`relationships` (`schema.py:782-787,302`) | chunk-only, no structural-element abstraction (`shared/abstractions/document.py:253-283`) — **EC-1 BLOCKED** |
| Signature technique | character-offset slice reconstruction for positions (`schema.py:837`) | config-selected ingestion provider behind an ABC (`services/ingestion_service.py:268`) |
| Pagination model | n/a (parser library) | offset/limit (`py/tests/integration/test_chunks.py:209-215`) — our project diverges to cursor (`chunks-store.ts:57-72`) |

## ADRs

### D1 — Element data model sourced from llama-index `TextNode`; r2r contributes the ingestion-provider DIP shape, not the element model

**Decision:** Adopt the llama-index `TextNode` field set (`text` + `start_char_idx`/`end_char_idx` + element-subtype via `IndexNode`-style discrimination + `SOURCE`/`NEXT` ordering) as the conceptual basis for our already-existing `Element`/`ElementLocation` contract. Map char offsets directly to `CharacterIndexLocation.start/.end`; model ordering as our flat `index: number` rather than a relationship linked-list. Take **nothing** structural from r2r's model.

**Rationale:** llama-index `schema.py:782-787` is the only reference with first-class character offsets + element typing + a `get_node_info()` that returns `{start,end}` (`schema.py:837`) — a near-exact analog of our `location.ts:13-17`. r2r `shared/abstractions/document.py:253-283` exposes only chunk-shaped text+metadata, so the EC-1 halt-loop checkpoint correctly BLOCKED the r2r half (Unbreakable Rule 3 — do not fabricate an r2r element model).

**Alternatives considered:** (a) port r2r's relationship/chunk-enrichment model — rejected, r2r has no element/position abstraction. (b) add a generic `metadata` bag to `Element` mirroring `BaseNode.metadata` (`schema.py:289`) — rejected for MVP (YAGNI; our per-kind fields cover the 6 kinds). (c) model order via NEXT/PREVIOUS links (`schema.py:221-222`) — rejected, a monotonic `index` int (`element.ts:15`) is simpler and is already the cursor key (KISS).

**Consequences:** the element model is fully specified by the existing contract + the offset mapping table above; `/to-plan` needs no further model research. The one recorded gap (no free-form metadata) is acceptable and reversible.

### D2 — Native-first per-format extraction; PDF bbox via unpdf `extractTextItems` with top-left y-flip; ML layout DEFERRED

**Decision:** Extract structural elements + coordinates natively per format: markdown/HTML char_index from mdast/hast `position.*.offset`; PDF bbox from `unpdf.extractTextItems` `StructuredTextItem.{x,y,width,height}`, flipped to top-left/y-down using page height (D5). Define an `ElementExtractor` domain interface (DIP) so an external ML layout engine can be swapped in later without touching the ingest service. PDF raster figure/caption + ML table-structure recovery are DEFERRED (ADR D4).

**Rationale:** Unbreakable Rule 9 + `rules/architecture.md` § DIP — every coordinate we need is reachable from parsers already vendored: `unpdf@1.6.2` re-exports `extractTextItems`/`getDocumentProxy`/`getResolvedPDFJS` (`index.d.mts:168-169,176,181`) with documented bottom-left coords (`index.d.mts:106-109`); `remark-parse`/`rehype-parse` populate `position` by default. The reference projects confirm that the *only* thing requiring an external dep is ML layout recovery — exactly the DashScope cloud path (`.claude/.../node-parser-relational-dashscope/pyproject.toml:35-37`) and r2r's `unstructured` provider (`providers/ingestion/unstructured/base.py:11`), both of which add API-key/network/cost. r2r's own DIP seam (`services/ingestion_service.py:268`) is the precedent for keeping that path swappable-but-not-default.

**Alternatives considered:** (a) adopt an external layout service (Unstructured.io / LlamaParse / DashScope) for uniform high-fidelity elements — rejected, adds API-key + network + cost + a new DIP boundary for a domain we serve from vendored parsers. (b) ship char_index for text formats only and skip PDF bbox — rejected, the edge-case review pre-validated that `extractTextItems` makes native bbox feasible, so deferral is unwarranted for text-PDFs. (c) keep raster-figure detection in scope — rejected (D4), it needs the ML path we are avoiding.

**Consequences:** v1 elements ship native, zero new external service; the ingest stage gains an `ElementExtractor` step writing to a new `elements` table. Honest limitation: scanned/complex-PDF ML table-structure + raster figures are out of v1. The `ElementExtractor` interface keeps the future external swap a one-impl change.

### D3 — Read-only API + store mirror the chunks slice exactly (cursor pagination, document-ownership 404 gate, register-only OpenAPI)

**Decision:** Build `GET /v1/documents/{id}/elements` + `GET /v1/elements/{id}` as a 1:1 structural copy of the chunks handler/store: cursor pagination keyed on `Element.index`, `{items, next_cursor}` envelope, document-ownership 404 workspace gate, `createRoute` register-only with `app.get()` handlers, and a read-only `ElementsRepository` (`listByDocumentId`/`getById`/`deleteByDocumentId`).

**Rationale:** the chunks slice already solved every cross-cutting concern — cursor parsing + 422 (`chunks.ts:99-103`), cross-workspace 404 via parent-document inheritance (`chunks.ts:104-124`), OpenAPI register-only (`chunks.ts:93-94`), in-memory seed for tests (`chunks-store.ts:46-55`). Mirroring it is DRY at the *pattern* level and minimizes review surface (`rules/architecture.md` § module cohesion). r2r's integration-test lifecycle (Q1) maps directly onto our in-memory seed + assert flow.

**Alternatives considered:** (a) offset/limit pagination like r2r (`test_chunks.py:209`) — rejected, our `(document_id, index)` unique index makes cursor strictly correct + dup-free (EC-1). (b) full zod-openapi typed handlers now — rejected, chunks deferred handler-type strictness to a follow-up (`chunks.ts:10-13`); match that posture.

**Consequences:** `/to-plan` can specify the elements API by reference ("mirror chunks.ts/chunks-store.ts"); the only net-new work is the response schema (6-kind union from `element.ts:32-39`) and the persistence table + ingest writer.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Keep the existing `Element`/`ElementLocation` contract as-is; map llama-index `start_char_idx`/`end_char_idx` → `CharacterIndexLocation` and model order as flat `index` | Q5, D1, architecture.md § domain | HIGH |
| 2 | Add an `ElementExtractor` domain interface (DIP); ship native per-format impls (mdast/hast `position.offset`, unpdf `extractTextItems`) as the default | Q6, D2, architecture.md § DIP, Unbreakable Rule 9 | HIGH |
| 3 | For PDF bbox, flip pdfjs bottom-left coords to top-left/y-down via page height; document the convention on `BoundingBoxLocation` | Q6, D2, D5 (plan) | HIGH |
| 4 | DEFER PDF raster figures + ML table-structure recovery; record as honest v1 limitation | Q2, Q3, D2, D4 (plan) | MEDIUM |
| 5 | Mirror `chunks.ts` + `chunks-store.ts` for the elements handler/store: cursor on `index`, `{items,next_cursor}`, document-ownership 404 gate, register-only OpenAPI | Q7, D3, architecture.md § cohesion | HIGH |
| 6 | Shape element extractor unit tests as inline-string fixtures with substring-reconstruction assertions (`text.slice(start,end) === element.text`) + node-kind typing | Q4, testing.md § 3 | HIGH |
| 7 | Shape API integration tests on the r2r lifecycle pattern (seed → list → assert count/identity/no-dup-cursor/404/cross-workspace-404) over the in-memory repo | Q1, testing.md § 2 | HIGH |
| 8 | Add an `elements` table + an ingest stage that runs the `ElementExtractor` and persists per-document elements (sole writer, read-only API) | Q3, Q5, D2, architecture.md § layers | HIGH |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| Q5 (r2r half only) | r2r `shared/abstractions/document.py:253-283` models chunks (text+metadata), NOT structural elements with positions or a `kind` discriminator — no element model to map. EC-1 checkpoint correctly fell back to llama-index. | None required — by design (EC-1). The element model is fully covered by llama-index `schema.py`. |

All other questions (Q1, Q2, Q3, Q4, Q6, Q7) answered with citations. Q5 is answered (llama-index half complete; r2r half BLOCKED-by-design).

## Halt-loop progress (audit trail)

- Iterations used: 1 / (single-pass execute — all reference paths pre-verified to exist)
- Questions answered: 6 fully (Q1, Q2, Q3, Q4, Q6, Q7) + Q5 (llama-index half; r2r half BLOCKED-by-design per EC-1)
- Questions blocked: 0 hard-blocked; 1 half-blocked-by-design (Q5 r2r)
- Citations verified: all reference paths + line numbers checked via grep/Read before writing
- Coverage corners populated: 4 / 4
- Q6 per-format native-feasibility verdict produced: PDF bbox FEASIBLE, markdown char_index FEASIBLE, HTML char_index FEASIBLE, PDF raster/ML DEFERRED

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-elements-plan.md`
- Confidence report: `.claude/knowledge-base/reviews/r4-api-elements-confidence-2026-06-20.md` (generated by `/discover-confidence`)
- Existing contracts: `packages/core/src/contract/element/element.ts`, `packages/core/src/contract/element/location.ts`
- Mirror source for the API slice: `packages/api/src/server/handlers/chunks.ts`, `packages/api/src/server/store/chunks-store.ts`
- Native parsers: `packages/core/src/domain/loaders/unpdf-loader.ts`, `remark-md-loader.ts`, `rehype-html-loader.ts`, `_section-walk.ts`
- Linked project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`
