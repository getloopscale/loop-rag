# Discovery Plan: Structured document elements pipeline (extraction → persistence → API)

> **Version 1.1** (edge-cases absorbed: 2 halt-loop checkpoints + ADRs D4/D5; 0 MUST FIX) — Investigate how to deliver R4.1.7 **elements** (`GET /v1/documents/{id}/elements` + `GET /v1/elements/{id}`) end-to-end: extract structural elements (title/text/table/figure/code/caption) with location coordinates (bbox for PDF, char_index for text) during ingest, persist them, and expose them read-only. The `Element`/`ElementLocation` contracts already exist (`packages/core/src/contract/element/`) but NOTHING produces or stores them. This discovery compares how `llama-index` (node model with `start_char_idx`/`end_char_idx`, markdown/relational element parsers) and `r2r` (chunk/element abstractions + ingestion service + integration tests) model and persist structural nodes, and validates whether our existing parsers (unpdf/pdfjs, remark/mdast, rehype/hast) can yield coordinates **with zero new external-service dependency**. Output: a blueprint that locks the elements data model, the extraction technique per format, the persistence schema, and the read-only API surface.

**Slug:** `r4-api-elements`
**Owner:** paulohenriquevn
**Created:** 2026-06-20
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

R4.1.7 chunks shipped (rc.18); **elements is PENDENTE** (`packages/api/ROADMAP.md` § R4.1.7). A code investigation (2026-06-20) established the gap precisely:

- The `Element` discriminated union (6 kinds) + `ElementLocation` (bbox / char_index) contracts exist at `packages/core/src/contract/element/element.ts` + `location.ts`, but `element.test.ts:8` explicitly notes "elements CRUD persistence is NOT part of the MVP DB schema — typically derived from parsing, not stored".
- No `elements` table exists (schema.ts + migrations 0000–0005: zero matches).
- The ingest loaders (`packages/core/src/domain/loaders/unpdf-loader.ts` uses `extractText` → page text only, no coords; `remark-md-loader.ts`, `rehype-html-loader.ts`) emit plain-text chunks with `pageNumber`/`headingPath` only.
- chunks carry no `element_id`/bbox.

The owner authorized the **full pipeline build with rework** (this is no longer a "register handler over existing data" slice). Per Unbreakable Rule 9 (don't reinvent / evaluate deps) the central open question is whether structural-element + coordinate extraction is feasible **natively** from the parsers already in the tree (avoiding an external layout service like Unstructured.io / LlamaParse, which would add an API-key + network + cost dependency — conflicting with `rules/architecture.md` § DIP boundaries and the project's self-contained posture). This discovery must answer that before `/to-plan`.

Cited project rules this discovery respects: `rules/architecture.md` (layer boundaries: extraction belongs in core domain, the elements table in core infrastructure, the API handler in packages/api — the domain defines the `Element` contract, infrastructure persists, interface exposes); `rules/testing.md` (the elements pipeline needs integration tests against real Postgres at the persistence boundary, unit tests for the per-format extractors); Unbreakable Rule 9 (prefer existing parsers over a new external dep).

## Objective

Produce a blueprint that lets us decide: **the elements data model, the per-format extraction technique (native vs external), the persistence schema + ingest stage, and the read-only API surface** — such that `/to-plan` can write an implementable, FAANG-level plan with no further research.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for `llama-index` + `r2r`
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question (data model, extraction technique per format, schema, API)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/schema.py`, `llama-index-core/llama_index/core/node_parser/`, `llama-index-core/tests/node_parser/` | Canonical node model (`start_char_idx`/`end_char_idx`, relationships) + markdown/element node parsers + their test fixtures — the closest analog to our element extraction + char_index location |
| `.claude/knowledge-base/references/r2r/` | `py/shared/abstractions/document.py`, `py/core/main/services/ingestion_service.py`, `py/core/providers/ingestion/`, `py/tests/integration/test_chunks.py`, `py/tests/integration/test_ingestion.py` | Chunk/element abstraction + ingestion provider pattern (native vs external parser deps) + integration-test pattern against real storage |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/{anythingllm,bullmq,inngest-js,pg-boss}/` | Not document-element domain (queue/UI references) |
| `.claude/knowledge-base/references/r2r/js/` | We mirror the Python ingestion model; the JS SDK is a client, not the extraction engine |
| `.claude/knowledge-base/references/llama-index/docs/`, `*/build/`, `*/dist/`, `*/.venv/`, `__pycache__/` | Docs + build artifacts, not source of truth |
| Embedding/retrieval reranking internals of either project | Elements is read-only over persisted structural data; retrieval is out of this slice |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index: 3.5h (data model + extraction technique are the core unknowns); r2r: 2.5h (ingestion-provider dep posture + integration-test pattern).

**Rationale:** llama-index is the closest analog for the node/element model with character offsets and for markdown/relational (table) element parsing; r2r informs the ingestion-service shape + whether a mature RAG framework relies on an external parser (Unstructured) or native parsing for elements/coords.

**Alternatives considered:** equal split (rejected — llama-index carries more of the unknowns); single-project deep dive (rejected — the native-vs-external dependency decision needs r2r's posture as a second data point).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project BLOCKED with reason "budget exhausted" and continue. If every remaining question across all projects is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest report.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3).

**Consequences:** the halt-loop stops iterating a project when its budget is exhausted; blocked questions surface in the blueprint `## Blocked questions` section as next-discovery seed.

### D2 — Investigation depth

**Decision:** Read end-to-end for the data-model + extraction-technique questions (Q5, Q6, Q7); ast-grep hotspot map then targeted Read for the test/dep/tool questions (Q1–Q4).

**Rationale:** the data model and extraction technique are the load-bearing decisions for `/to-plan`; they justify full reads. Dep/tool/test questions only need the shape, so a hotspot map + targeted read suffices.

**Consequences:** deeper token spend on Q5–Q7; the blueprint's recommendations are strongest there (by design).

### D3 — Native-first extraction bias (decision about WHAT to favor in synthesis)

**Decision:** the blueprint SHALL recommend the native-parser path (pdfjs `getTextContent` transforms for bbox; mdast/hast `position.offset` for char_index) UNLESS the discovery finds a concrete blocker (e.g., unpdf does not re-export the pdfjs document proxy needed for `getTextContent`).

**Rationale:** Unbreakable Rule 9 + `rules/architecture.md` — an external layout service adds an API-key/network/cost dependency and a DIP boundary to a domain we can serve from parsers already vendored. The reference projects are studied to confirm the model + to surface what we'd LOSE natively (e.g., ML table-structure detection), not to import their external deps.

**Consequences:** if Q6 finds unpdf cannot expose per-item coordinates, the blueprint must honestly record bbox as DEFERRED (text-format char_index ships first) rather than pull in an external parser to force PDF bbox. **Pre-validated (edge-case review 2026-06-20):** `unpdf@1.6.2` exports `extractTextItems` + `getDocumentProxy` + `getResolvedPDFJS` — native PDF coordinate extraction IS feasible, so the native path is confirmed, not speculative.

### D4 — Native figure/table scope boundary (absorbed from EC-3 / EC-4)

**Decision:** the blueprint recommends NATIVE extraction for `title`/`text`/`code`/`table` (markdown/HTML via mdast/hast nodes) + `title`/`text` (PDF via text-item clustering with bbox). **PDF raster figure/caption detection and ML table-structure recovery from complex PDFs are DEFERRED** — they require an ML/external layout model (e.g., llama-index delegates this to DashScope cloud, per `references/llama-index/llama-index-integrations/node_parser/llama-index-node-parser-relational-dashscope/pyproject.toml`), which conflicts with the native-first D3 + Unbreakable Rule 9.

**Rationale:** deterministic AST/text-item extraction covers the high-value structural elements with zero external dependency; ML layout recovery is a separate, heavier slice. Markdown `image` nodes still yield `figure`+caption natively; only PDF raster figures are deferred.

**Consequences:** v1 elements ship without ML table-structure recovery from scanned/complex PDFs; honest limitation recorded for the blueprint + plan.

### D5 — bbox coordinate convention (absorbed from EC-5)

**Decision:** the blueprint SHALL declare the bbox convention for `BoundingBoxLocation` (`packages/core/src/contract/element/location.ts`): **top-left origin, y grows downward, units = PDF points, `page` 1-indexed**, derived from the pdfjs text-item `transform` matrix (which is bottom-left origin in PDF user-space — the extractor flips y using page height).

**Rationale:** the contract's `{x0,y0,x1,y1}` does not declare an origin; pinning it now prevents an ambiguity discovered mid-implementation. Top-left/y-down matches typical UI/image conventions consumers expect.

**Consequences:** the ingest extractor owns the y-flip (page height from the pdfjs page viewport); consumers receive a consistent top-left coordinate space.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep / glob map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r integration-test chunk/element persistence + retrieval against real storage (fixtures, assertions, lifecycle)? | tests | `.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py`, `.../test_ingestion.py` | `ast-grep run -p 'def test_$NAME($$$): $$$' --lang python` over the two test files to list test cases | Read each relevant test + its fixture/setup to capture what storage is wired, what is asserted about chunk identity/order/metadata | Table: test name → fixture → assertion type, with `references/r2r/...:line` per row |
| Q2 | Which deps do llama-index's structural/element node parsers (markdown, relational/table) pull, and are they native or external (ML/service)? | deps | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/`, `.../llama-index-integrations/node_parser/llama-index-node-parser-relational-dashscope/pyproject.toml` | Glob `pyproject.toml`/`__init__.py` under node_parser dirs (text-shape — Fase A may be skipped); Grep import lines for external packages | Read each parser's imports + pyproject to classify native (stdlib/markdown AST) vs external (cloud/ML) | Dep table per parser: name → native/external → what it buys |
| Q3 | What parser/provider does r2r's ingestion service use to produce structured chunks/elements — native or an external layout engine (e.g., unstructured)? | deps | `.claude/knowledge-base/references/r2r/py/core/main/services/ingestion_service.py`, `.../core/providers/ingestion/` | `ast-grep run -p 'import $$$' --lang python` + Grep for `unstructured`/`parse`/`partition` over the ingestion provider dir | Read the ingestion provider wiring to determine the parser dependency posture | Prose + citation: which parser dep, native vs external, how swapped (DIP?) |
| Q4 | How do the reference projects supply structured-document test fixtures (markdown with tables/headings, etc.) for element parsing? | tools | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_markdown_element.py`, `.../test_markdown.py`, `.../test_html.py` | Glob the test_*.py in tests/node_parser; identify inline-string vs file fixtures | Read each to capture the fixture style (inline markdown string vs fixture file) + how positions are asserted | Fixture-style summary + how we should shape our element test fixtures |
| Q5 | How does llama-index model a node/element with character offsets + relationships, and how does r2r model a chunk/element abstraction — what fields map to our `Element`/`ElementLocation`? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py`, `.claude/knowledge-base/references/r2r/py/shared/abstractions/document.py` | `ast-grep run -p 'class $NAME($$$): $$$' --lang python schema.py` + document.py to list node/chunk classes | Read `BaseNode`/`TextNode` (`start_char_idx`/`end_char_idx`, `relationships`, `metadata`) + r2r chunk/element classes end-to-end | Field-mapping table: ref field → our `Element`/`ElementLocation` field; gaps + index/ordering model |
| Q6 | Can our existing parsers expose coordinates/offsets WITHOUT a new external dep — pdfjs `getTextContent` transforms (bbox) via unpdf, and mdast/hast `position.offset` (char_index)? | techniques | (project source — real paths) `packages/core/src/domain/loaders/unpdf-loader.ts`, `remark-md-loader.ts`, `rehype-html-loader.ts`, `_section-walk.ts`; cross-ref `references/llama-index/.../node_parser/` for the offset technique | `ast-grep run -p 'position' / 'transform' / 'getTextContent'` over the loaders; Grep unpdf exports for `getDocumentProxy`/`getResolvedPDFJS` | Read each loader to determine what positional data is reachable today + what minimal change unlocks bbox (PDF) vs char_index (md/html) | Feasibility verdict per format: bbox-PDF (feasible/blocked + why), char_index-md, char_index-html — with the native technique |
| Q7 | What read-only API + persistence surface should elements mirror from the existing chunks slice (handler, store, workspace scoping, pagination, OpenAPI register-only)? | techniques | (project source — real paths) `packages/api/src/server/handlers/chunks.ts`, `packages/api/src/server/store/chunks-store.ts`; cross-ref `references/r2r/py/sdk/sync_methods/chunks.py` for the SDK read shape | `ast-grep run -p 'createRoute($$$)'` + `'app.get($$$)'` over chunks.ts | Read chunks.ts + chunks-store.ts end-to-end to capture the exact mirror (route defs, pagination cursor, doc-ownership 404 gate, register-only ADR D1) | API+store blueprint: routes, store interface, scoping, pagination, OpenAPI registration for elements |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2, Q3 | Covered |
| Tools | Q4 | Covered |
| Techniques | Q5, Q6, Q7 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | every `.claude/knowledge-base/references/{project}/{path}` declared in Fase A exists | Mark Qx BLOCKED reason "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 retries empty, mark Qx BLOCKED reason "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total references citations ≥ 1 / 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | budget not exhausted | When exhausted, mark remaining Qx for that project BLOCKED reason "budget exhausted"; advance |
| Before answering Q5 (r2r half) | r2r `document.py` has a structural-element abstraction (not just `Chunk`) | If absent, mark r2r half of Q5 BLOCKED reason "r2r models chunks, not elements"; rely on llama-index `schema.py` for the element model (EC-1) |
| Q6/Q7 citation density | project-source paths (`packages/core/...`, `packages/api/...`) count as first-class evidence; Q6/Q7 each carry ≥1 references cross-ref | Do NOT BLOCK Q6/Q7 for low references-density (EC-2) |
| Before promising complete | all 4 coverage corners have populated sections AND Q6 yields a concrete native-feasibility verdict per format (bbox-PDF confirmed feasible via unpdf `extractTextItems`) | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path (project-source paths in Q6/Q7 are real repo paths, not references)
- [ ] At least one ADR section in the blueprint synthesizes decisions (data model, extraction technique, schema, API)
- [ ] Q6 produces a per-format native-feasibility verdict (bbox-PDF / char_index-md / char_index-html)
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r4-api-elements-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules (Unbreakable Rule 9 / `architecture.md` / `testing.md`)
