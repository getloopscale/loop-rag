---
slug: r4-api-elements
created_at: 2026-06-20
goal: Ship native structured-element extraction (title/text/code/table/figure with char_index or bbox location) end-to-end — extractor → elements table → read-only API — with zero external-service dependency.
---

# Plan: Structured document elements pipeline (`r4-api-elements`)

> **Version 1.1** (edge-cases absorbed: 3 MUST FIX — EC-1 PDF MediaBox height, EC-2 insertMany empty guard, EC-3 missing-position guard; + 3 SHOULD TEST — EC-4 idempotent re-create, EC-5 cell plain-text, EC-6 unicode offsets; 2 DOCUMENT — EC-7 top-level walk, EC-8 URL-HTML-as-text) — Implements R4.1.7 **elements**: a native `ElementExtractor` (markdown/HTML/text → `char_index`; PDF → `bbox`) in `@usetheo/rag` core, an `elements` Postgres table + `ElementsRepository`, element extraction wired at the document-creation boundary (where original bytes + mime are available — the only place structure is recoverable), and a read-only API `GET /v1/documents/{doc_id}/elements` + `GET /v1/elements/{id}` mirroring the chunks slice. Grounded in the blueprint `knowledge-base/discoveries/blueprints/r4-api-elements-blueprint.md` (SHIPPABLE_WITH_CAVEATS) — ADRs D1 (model from llama-index `TextNode`), D2 (native-first extraction), D3 (mirror chunks). Zero external layout service (Unbreakable Rule 9).

## Goal

> Enable API consumers to retrieve a document's structural elements (titles, paragraphs, code blocks, tables, figures) with location coordinates, so that the published spec and stored data expose document layout, measured by the integration test `elements.integration.test.ts` returning 5/5 lifecycle assertions green (count / identity / no-dup cursor / 404 / cross-workspace-404) AND the `elements_extracted_total` runtime counter observed non-zero in an ingest workload.

## Context

R4.1.7 chunks shipped (rc.18); **elements is PENDENTE** (`packages/api/ROADMAP.md` § R4.1.7). The `Element`/`ElementLocation` contracts already exist (`packages/core/src/contract/element/element.ts`, `location.ts`) but nothing produces or stores them — no `elements` table, no extraction. A 2026-06-20 discovery (blueprint above, owner-authorized full build) established that structural-element + coordinate extraction is feasible **natively** from parsers already vendored (`unpdf@1.6.2` re-exports `extractTextItems`/`getDocumentProxy`; `remark-parse`/`rehype-parse` populate `position.offset` by default), avoiding an external layout service (Unstructured/LlamaParse) per Unbreakable Rule 9.

A plan-time finding refines the wiring: the ingest **worker** is NOT format-aware — it uses `createTxtLoader()` unconditionally (`packages/api/src/worker-stage-executor.ts:82`, `app.ts:230`) over `doc.metadata.raw_content`, which is already-flattened text by worker time. Format-aware parsing only happens at the **document-creation handler boundary** (`packages/api/src/server/ingest/file-to-text.ts:10-13`, where the original buffer + mime are in hand at `documents.ts:138-146`). Therefore element extraction MUST run at that boundary (ADR D4), which conveniently also makes the PDF buffer available for native bbox.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/contract/element/element.ts` | 41 | `5eedc4e` (2026-06-10) | The 6-kind `Element` discriminated union (text/title/table/figure/code/caption) | Keep schema shape stable — it is the API + persistence contract |
| `packages/core/src/contract/element/location.ts` | 37 | `5eedc4e` (2026-06-10) | `ElementLocation` = `bbox`\|`char_index` | Keep `end >= start` refine; `bbox {page,x0,y0,x1,y1}` |
| `packages/core/src/contract/element/index.ts` | ~3 | `5eedc4e` (2026-06-10) | barrel export | additive only |
| `packages/core/src/domain/elements/extractor.ts` (NEW) | 0 | — | (NEW) `ElementExtractor` interface + dispatch | — |
| `packages/core/src/domain/elements/markdown-extractor.ts` (NEW) | 0 | — | (NEW) mdast → elements (char_index) | — |
| `packages/core/src/domain/elements/html-extractor.ts` (NEW) | 0 | — | (NEW) hast → elements (char_index) | — |
| `packages/core/src/domain/elements/text-extractor.ts` (NEW) | 0 | — | (NEW) plain text → paragraph elements (char_index) | — |
| `packages/core/src/domain/elements/pdf-extractor.ts` (NEW) | 0 | — | (NEW) unpdf `extractTextItems` → bbox elements | — |
| `packages/core/src/domain/elements/index.ts` (NEW) | 0 | — | (NEW) barrel | — |
| `packages/core/src/infrastructure/db/schema.ts` | 364 | `eb17ce0` (2026-06-20) | drizzle table defs (`chunks` at :271) | Keep existing tables/columns; additive `elements` table only |
| `packages/core/src/infrastructure/db/migrations/0006_*.sql` (NEW) | 0 | — | (NEW) `elements` table migration | — |
| `packages/core/src/infrastructure/db/migrations/meta/_journal.json` | (6 entries) | `eb17ce0` (2026-06-20) | drizzle journal | Append idx:6 only; never edit prior entries |
| `packages/api/src/server/store/elements-store.ts` (NEW) | 0 | — | (NEW) `ElementsRepository` (in-memory + pg) mirror of chunks-store | — |
| `packages/api/src/server/store/chunks-store.ts` | 90 | `2d54d9b` (2026-06-10) | reference template (cursor pagination, in-memory seed) | read-only reference; not modified |
| `packages/api/src/server/ingest/element-ingest.ts` (NEW) | 0 | — | (NEW) thin orchestrator: extractor → repository (sole writer) | — |
| `packages/api/src/server/handlers/documents.ts` | 685 | `25c2dc4` (2026-06-20) | document-creation handlers (multipart/raw/url) | Keep all status codes/behaviour; add ONE element-ingest call per create path; do NOT grow file (delegate to element-ingest.ts) |
| `packages/api/src/server/handlers/elements.ts` (NEW) | 0 | — | (NEW) read-only handlers, mirror chunks.ts | — |
| `packages/api/src/server/handlers/elements.routes.ts` (NEW) | 0 | — | (NEW) OpenAPI route defs (register-only) | — |
| `packages/api/src/server/handlers/chunks.ts` | 127 | `dcf5ee2` (2026-06-20) | reference template for handler shape | read-only reference |
| `packages/api/src/server/app.ts` | 332 | `dcf5ee2` (2026-06-20) | composition root | additive wiring only (register elements routes + repo) |
| `packages/api/tests/contract/openapi.contract.test.ts` | 222 | `25c2dc4` (2026-06-20) | OpenAPI contract suite | extend ALL_V1_ROUTES with the 2 element routes |
| `CHANGELOG.md` | — | — | public contract | add `[Unreleased] § Added` entry |
| `packages/api/ROADMAP.md` | — | `22ff295` (2026-06-20) | roadmap | flip R4.1.7 elements → DONE post-merge |

### Current callers / dependents

- **Symbol:** `Element` / `ElementSchema` (`packages/core/src/contract/element/element.ts:32,40`)
  - Callers (production): none yet (contract defined, unused) — `grep -rln "from '@usetheo/rag/contract/element'" packages/` → only `element.test.ts`.
  - Callers (tests): `packages/core/src/contract/element/element.test.ts`.
  - External: no — internal contract.
- **Symbol:** `registerChunksRoutes` / `ChunksRepository` (`chunks.ts`, `chunks-store.ts`) — NOT modified; used as structural template only.
- **Symbol:** `createApp` composition (`packages/api/src/server/app.ts`) — callers: server entrypoint + every contract/integration test via `createApp({})`. Adding element route registration + repo is additive.
- **Symbol:** the multipart handler `POST /v1/documents` + `POST /raw` + `POST /url` in `documents.ts` — callers: contract tests `documents-*.contract.test.ts`. Adding an element-ingest call must NOT change their status codes (invariant).

### Domain glossary

- **Element** — a structural unit of a parsed document (title/text/table/figure/code/caption) with an `index`, a `location`, and per-kind fields.
- **ElementLocation** — where the element sits: `char_index {start,end}` (text formats) or `bbox {page,x0,y0,x1,y1}` (PDF).
- **char_index** — character offset range into the original source string; satisfies `source.slice(start,end) === element.text`.
- **bbox** — bounding box in PDF points, **top-left origin, y grows down** (ADR D5), 1-indexed page.
- **ElementExtractor** — domain interface that maps `(content, format)` → `Element[]`; native per-format impls.
- **document-creation boundary** — the handler path (`documents.ts`) where the original bytes + mime are available, before flattening to `raw_content`.

### Architecture boundaries affected

- **Domain (core):** `ElementExtractor` interface + native impls live in `packages/core/src/domain/elements/` — domain owns extraction logic (`rules/architecture.md § 1` interface defined by domain).
- **Infrastructure (core):** the `elements` table lives in `packages/core/src/infrastructure/db/schema.ts` + migration.
- **Interface (api):** the read handler + the ingest orchestrator live in `packages/api/src/server/` — they DEPEND on the core extractor + the repository abstraction (DIP; api → core only, never core → api, `rules/architecture.md § 1-2`).
- **DIP seam:** the ingest orchestrator depends on the `ElementExtractor` interface, so a future external-layout impl swaps in without touching handlers (mirrors r2r's `IngestionProvider` ABC — Blueprint Q3).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/r4-api-elements-blueprint.md` — Q5 (llama-index `TextNode.start_char_idx`/`end_char_idx` → our `CharacterIndexLocation`), Q6 (per-format native-feasibility verdict), Q7 (chunks mirror), ADRs D1/D2/D3.
- **Reference (llama-index):** `knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py:782-787,837` — character-offset node model; `tests/node_parser/test_markdown_element.py:2689` — the `source.slice(start,end)===text` test idiom.
- **Reference (r2r):** `knowledge-base/references/r2r/py/core/providers/ingestion/__init__.py:2-12` — provider ABC DIP seam; `py/tests/integration/test_chunks.py:71-84,209-224` — lifecycle + pagination test pattern.
- **Internal pattern:** `packages/api/src/server/handlers/chunks.ts` + `packages/api/src/server/store/chunks-store.ts` — the exact read-API + cursor-store template to mirror (Blueprint Q7/D3).
- **Internal pattern:** `packages/api/src/server/handlers/documents.routes.ts` (rc.29) — the register-only `*.routes.ts` co-location pattern for OpenAPI defs under the file-size budget.

## Objective

- [ ] `ElementExtractor` interface + native per-format extractors (markdown/html/text char_index; pdf bbox) in core, unit-tested with substring-reconstruction assertions.
- [ ] `elements` table + migration + `ElementsRepository` (in-memory + pg), integration-tested against real Postgres.
- [ ] Element extraction wired at the document-creation boundary (sole writer), with an `elements_extracted_total` runtime counter.
- [ ] Read-only `GET /v1/documents/{doc_id}/elements` + `GET /v1/elements/{id}`, mirroring chunks (cursor pagination, document-ownership 404 gate, register-only OpenAPI).
- [ ] OpenAPI contract test extended; full suite + typecheck + lint green; CHANGELOG updated — verified by `pnpm -r test && pnpm -r typecheck`.

## ADRs

### D1 — Element data model adopts the existing contract; offsets map from llama-index `TextNode`

**Decision:** Use the existing `Element`/`ElementLocation` contracts as-is. Map extractor output: `char_index.start/.end` from AST `position.start.offset`/`end.offset`; ordering as the flat `index: number`; per-kind fields (`title.level`, `code.language`, `table.rows`, `figure.caption`).

**Rationale:** Blueprint D1 — llama-index `schema.py:782-787` is the canonical character-offset model and maps near-1:1 to `location.ts:13-17`. The contract already exists; reusing it avoids a parallel type (DRY, Unbreakable Rule 12).

**Alternatives considered:** (a) add a generic `metadata` bag to `Element` mirroring `BaseNode.metadata` — rejected (YAGNI; per-kind fields suffice for MVP). (b) model order via prev/next links — rejected (flat `index` is simpler and is the cursor key — KISS).

**Consequences:** No contract change; the cursor key is `Element.index`.

### D2 — Native-first per-format extraction behind an `ElementExtractor` interface (DIP)

**Decision:** Define `ElementExtractor` in core domain; ship native impls: markdown (mdast `position.offset`), html (hast `position.offset`), text (paragraph split), pdf (unpdf `extractTextItems` → bbox). A dispatcher selects by format.

**Rationale:** Unbreakable Rule 9 + `rules/architecture.md § 2` — every coordinate is reachable from vendored parsers; the interface keeps a future external-layout engine a one-impl swap (Blueprint Q3 r2r `IngestionProvider` precedent).

**Alternatives considered:** (a) external layout service (Unstructured/LlamaParse) — rejected (API-key + network + cost + new DIP boundary). (b) extract in the worker over `raw_content` — rejected (worker is not format-aware and sees flattened text; ADR D4).

**Consequences:** core gains a `domain/elements/` module; the external path is deferred but trivially swappable.

### D3 — Read-only API + store mirror the chunks slice exactly

**Decision:** Build `GET /v1/documents/{doc_id}/elements` + `GET /v1/elements/{id}` as a 1:1 structural copy of chunks: cursor pagination on `Element.index`, `{items, next_cursor}` envelope, document-ownership 404 workspace gate, register-only OpenAPI (`createRoute` + `registerPath`, `bearerAuth`), read-only `ElementsRepository` (`listByDocumentId`/`getById`/`deleteByDocumentId`).

**Rationale:** Blueprint Q7/D3 — chunks already solved every cross-cutting concern (cursor 422, cross-workspace 404 via parent-doc inheritance, register-only OpenAPI, in-memory seed). Mirroring minimizes review surface (`rules/architecture.md § 3` cohesion).

**Alternatives considered:** (a) offset/limit like r2r — rejected (our `(document_id, index)` unique index makes cursor dup-free). (b) full zod-openapi typed handlers — rejected (chunks deferred handler-type strictness; match that posture).

**Consequences:** the only net-new API work is the `ElementResponse` schema (6-kind union) + the table.

### D4 — Element extraction runs at the document-creation boundary, not in the worker

**Decision:** Extract + persist elements synchronously in the document-creation handlers (`POST /v1/documents` multipart, `POST /raw`, `POST /url`) via a thin `element-ingest.ts` orchestrator that calls the core extractor + `ElementsRepository`. Best-effort (failure logged, never fails the document create — mirrors the webhook-emit posture in `collections.ts`).

**Rationale:** Context finding — the worker uses `createTxtLoader()` unconditionally over flattened `raw_content` (`worker-stage-executor.ts:82`); structure (and the PDF buffer for bbox) is ONLY available at the handler boundary (`documents.ts:138-146`, `file-to-text.ts:10-13`). This is the only place native structural extraction is correct.

**Alternatives considered:** (a) extract in the worker — rejected (format lost, buffer discarded). (b) persist the raw buffer (blob storage) and extract async in the worker — rejected (blocked by the separate `r4-api-documents-blob-storage` backlog item; out of scope). (c) make extraction synchronous-blocking the 202 response — mitigated by best-effort + the work being bounded by `MAX_RAW_CONTENT_BYTES`.

**Consequences:** elements appear shortly after document create (synchronous at the boundary), not after async ingest. `POST /url` PDFs (fetched as text) get char_index, not bbox (no buffer) — acceptable; multipart PDF uploads get bbox. Documented limitation.

### D5 — bbox coordinate convention: top-left origin, y grows down, PDF points, 1-indexed page

**Decision:** The pdf extractor flips pdfjs bottom-left coords to top-left/y-down using page height: `x0=item.x`, `y0=pageHeight-(item.y+item.height)`, `x1=item.x+item.width`, `y1=pageHeight-item.y`, `page` 1-indexed.

**Rationale:** `BoundingBoxLocation` (`location.ts:3-10`) declares no origin; pinning it prevents mid-implementation ambiguity. Top-left/y-down matches UI/image consumer expectations (Blueprint D5).

**Alternatives considered:** preserve pdfjs bottom-left — rejected (surprises consumers; undocumented).

**Consequences:** the extractor owns the y-flip; page height comes from the pdfjs page viewport via `getDocumentProxy`.

### D6 — Format detection from mime (multipart) / heuristic (raw)

**Decision:** Determine the extractor format from the mime at multipart upload (`text/markdown`→markdown, `text/html`→html, `application/pdf`→pdf, `text/plain`→text); for `POST /raw` (no mime) default to `text` unless an optional `content_format` field is provided; for `POST /url` use the fetched content-type when available else `text`.

**Rationale:** mime is the authoritative format signal and is already validated at multipart upload (`documents.ts:136-138` `isSupportedMime`). KISS — no content sniffing.

**Alternatives considered:** content sniffing / extension-from-name — rejected (unreliable; mime is already on hand).

**Consequences:** `POST /raw` markdown bodies extract as `text` unless the caller opts into `content_format: 'markdown'` (additive, backward-compatible).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Synchronous extraction adds latency to document-create | Medium | Best-effort + bounded by `MAX_RAW_CONTENT_BYTES`; extraction is pure CPU over already-in-memory bytes; never blocks the 202 on failure (D4) | implementer |
| PDF bbox only for multipart uploads (URL PDFs lack a buffer) | Low | Documented limitation (D4); URL PDFs still get char_index over fetched text | implementer |
| `documents.ts` is already 685 LoC (>500 budget) | Medium | Delegate all element logic to new `element-ingest.ts`; add only a single call site per create path; do NOT grow documents.ts materially | implementer |
| pdfjs coordinate-space mistakes (y-flip) | Medium | D5 convention pinned; unit test asserts a known fixture's bbox against hand-computed values | implementer |
| Element extraction double-parses (handler already parsed for text) | Low | Acceptable CPU cost; the structural parse is needed for positions the text-flatten discards | implementer |
| New `elements` table migration on a live DB | Low | Additive table only (no alter of existing); `drizzle-kit` migration + journal append idx:6 | implementer |

## Unresolved Questions

- Q1 — For `POST /raw` markdown bodies without `content_format`, elements extract as plain text (D6). Is the optional `content_format` field sufficient, or should we sniff? → Resolved at plan time: opt-in field, no sniffing (KISS); revisit if consumers complain.
- Q2 — Should element extraction failure surface any signal to the caller? → Resolved: best-effort, logged via the runtime counter `elements_extract_failed_total`; the document create is never failed (D4).
- Q3 — Do we re-extract elements on document update (PUT /raw, /url, /file)? → Resolved at plan time: YES — the update paths delete old elements (`deleteByDocumentId`) then re-extract, mirroring the chunk re-ingest already in those handlers. Covered by T4.2.

## Dependencies

**No new runtime or dev dependencies.** The entire pipeline is built from libraries already vendored (Unbreakable Rule 9 / ADR D2 native-first). The plan reuses, at their currently-pinned versions:

| Package | Version (pinned) | Workspace | Used for |
|---|---|---|---|
| `unpdf` | `~1.6.2` | `@usetheo/rag` (core) | PDF coordinate extraction via `extractTextItems` / `getDocumentProxy` (T2.2) |
| `remark-parse` | `^11.0.0` | core | markdown → mdast with `position.offset` (T1.1) |
| `rehype-parse` | `^9.0.0` | core | HTML → hast with `position.offset` (T1.2) |
| `unified` | `^11.0.0` | core | parser driver for remark/rehype (T1.1, T1.2) |
| `@paralleldrive/cuid2` | `^2.3.1` | core | `elt_` element id generation (T1.1) |
| `drizzle-orm` | `^0.45.0` | core | `elements` table def + migration (T3.1) |
| `zod` | `^3.25.0` | core/api | existing `Element`/`ElementLocation` contracts (reused as-is) |
| `@hono/zod-openapi` | `^0.18.0` | `@usetheo/rag-api` | register-only `createRoute` defs for the 2 element routes (T5.1) |
| `pg` | `^8.13.0` | api | `ElementsRepository` pg impl (T3.2) |

No external layout service (Unstructured.io / LlamaParse / cloud) is added — the design's central decision (D2). Since no dependency is introduced, there is no new CVE surface beyond what the existing audit already covers; `/deps-audit` runs against the unchanged manifests.

## Dependency Graph

```
Phase 0 (extractor iface + dispatch)
   │
   ├──▶ Phase 1 (md + html extractors)  ──┐
   │                                       │
   └──▶ Phase 2 (text + pdf extractors) ──┤
                                           ▼
Phase 3 (elements table + repository) ──▶ Phase 4 (ingest wiring at boundary)
                                           │
                                           ▼
                                  Phase 5 (read-only API)
                                           │
                                           ▼
                                  Phase 6 (Integration Validation)
```

Phases 1 and 2 can run in parallel after Phase 0. Phase 3 (persistence) can run in parallel with Phase 1/2 (it only depends on the contract, not the extractors). Phase 4 needs 1+2+3. Phase 5 needs 3. Phase 6 last.

---

## Phase 0: ElementExtractor interface + format dispatch

**Objective:** Establish the DIP seam and the per-format dispatcher in core domain.

### T0.1 — `ElementExtractor` interface + `extractElements` dispatcher

#### Objective
Define `ElementExtractor` (the interface) + `ElementFormat` union + a `extractElements(input)` dispatcher that routes to the per-format impl.

#### Why this step (action + reasoning)
1. **What this step does** — adds `packages/core/src/domain/elements/extractor.ts` with the interface `{ extract(input): Element[] }`, the `ElementFormat = 'markdown'|'html'|'text'|'pdf'` type, and a pure dispatch function.
2. **Why it is necessary now** — every later extractor + the ingest orchestrator depends on this seam (ADR D2). Defining it first lets Phases 1/2 implement against a stable contract and the orchestrator (Phase 4) depend on the interface, not concretes (DIP, `rules/architecture.md § 2`).

#### Evidence
Existing contract `packages/core/src/contract/element/element.ts:32-40` (the output type); blueprint ADR D2; r2r provider-ABC precedent `knowledge-base/references/r2r/py/core/providers/ingestion/__init__.py:2-12`.

#### Files to edit
```
packages/core/src/domain/elements/extractor.ts (NEW) — interface + ElementFormat + dispatcher
packages/core/src/domain/elements/extractor.test.ts (NEW) — RED: dispatcher routes by format; unknown format throws
packages/core/src/domain/elements/index.ts (NEW) — barrel
```

#### Deep file dependency analysis
- New module; imports only `Element` from `../../contract/element/index.js`. No downstream yet (Phase 1/2/4 will import).

#### Deep Dives
- `ElementExtractorInput = { content: string | Uint8Array; documentId: string; format: ElementFormat }`. PDF uses `Uint8Array`; text formats use `string`.
- Dispatcher: `switch(format)` → calls the registered impl; `default` throws `UnknownElementFormatError` (fail-loud, Unbreakable Rule 8).
- The dispatcher takes a map `{ [format]: ElementExtractor }` injected (DIP) so tests can stub.

#### Pseudo-code / Signatures
```pseudocode
interface ElementExtractor { extract(input: ElementExtractorInput): Promise<Element[]> }
type ElementFormat = 'markdown' | 'html' | 'text' | 'pdf'
function makeExtractElements(impls: Record<ElementFormat, ElementExtractor>):
  return async (input) =>
    impl = impls[input.format] ?? throw UnknownElementFormatError(input.format)
    return impl.extract(input)
```

#### Tasks
1. Add the interface + types + `UnknownElementFormatError`.
2. Add `makeExtractElements(impls)` dispatcher.
3. Barrel export.

#### TDD
```
RED:     test_dispatcher_routes_markdown_to_markdown_impl() — stub impls, assert correct impl called
RED:     test_dispatcher_throws_on_unknown_format() — assert UnknownElementFormatError
GREEN:   implement interface + dispatcher
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -t "element extractor dispatch"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `makeExtractElements` routes to the right impl; unknown format throws.
- [ ] Pass: size — `extractor.ts` ≤ 500 lines.
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -t "element extractor"` green.
- [ ] `pnpm -r typecheck` clean.

---

## Phase 1: Markdown + HTML extractors (char_index)

**Objective:** Native structural extraction from mdast/hast with character offsets.

### T1.1 — Markdown extractor (mdast `position.offset`)

#### Objective
`MarkdownElementExtractor` walks the mdast tree and emits `title`(heading→level), `code`(→language), `table`(→rows), `figure`(image→caption), `text`(paragraph) elements with `char_index` locations.

#### Why this step (action + reasoning)
1. **What this step does** — adds `markdown-extractor.ts` using `remark-parse` to parse content → mdast, walking top-level nodes, reading `node.position.start.offset`/`end.offset`.
2. **Why it is necessary now** — markdown is the highest-value text format and the cleanest native case (Blueprint Q6: positions populated by default); it validates the char_index contract end-to-end before PDF.

#### Evidence
`packages/core/src/domain/loaders/remark-md-loader.ts:42-65` (existing remark parse + node walk; positions currently discarded); Blueprint Q6 `Technique 2`; llama-index idiom `knowledge-base/references/llama-index/llama-index-core/tests/node_parser/test_markdown_element.py:2689`.

#### Files to edit
```
packages/core/src/domain/elements/markdown-extractor.ts (NEW)
packages/core/src/domain/elements/markdown-extractor.test.ts (NEW) — RED tests
```

#### Deep file dependency analysis
- Imports `remark-parse` + `unified` (already deps, used by `remark-md-loader.ts`), `Element` contract. No downstream until Phase 4 dispatch wiring.

#### Deep Dives
- mdast kind dispatch: `heading`→`title` (`depth`→`level`), `code`→`code` (`lang`→`language`), `table`→`table` (`children` rows→`string[][]`, first row `has_header`), `image`→`figure` (`alt`/`title`→`caption`), `paragraph`/other→`text`.
- `index` is the monotonic position among emitted elements. `id` via `ElementIdSchema` generator (`elt_` + cuid2 — reuse `createId`).
- Invariant: for text-bearing kinds, `content.slice(loc.start, loc.end) === element.text` (llama-index idiom).
- EC-3 guard: `if (node.position?.start?.offset == null || node.position?.end?.offset == null) continue;` — skip position-less nodes, never throw.
- EC-5: table cell text = the rendered plain text of the cell's inline children (walk `cell.children`), NOT the raw markdown nor the inline AST.

#### Pseudo-code / Signatures
```pseudocode
extract({content, documentId}):
  tree = unified().use(remarkParse).parse(content)
  out = []; i = 0
  for node in tree.children:
    loc = { kind:'char_index', start:node.position.start.offset, end:node.position.end.offset }
    el = mapNodeToElement(node, loc, documentId, i++)
    if el: out.push(el)
  return out
```

#### Tasks
1. Parse content → mdast.
2. Map each top-level node to an `Element` by kind.
3. Assign monotonic `index` + `elt_` id + `created_at`.

#### TDD
```
RED:     test_markdown_heading_becomes_title_with_level() — '# Hi' → {kind:'title',level:1,text:'Hi'} and slice(start,end) round-trips
RED:     test_markdown_code_fence_becomes_code_with_language() — ```ts block → {kind:'code',language:'ts'}
RED:     test_markdown_table_becomes_table_rows() — pipe table → rows string[][], has_header true
RED:     test_markdown_image_becomes_figure_with_caption() — ![cap](url) → {kind:'figure',caption:'cap'}
RED:     test_markdown_paragraph_becomes_text() — plain para → {kind:'text'}; slice round-trips
RED:     test_markdown_node_without_position_is_skipped() — EC-3: synthetic node, position null → skipped, no throw
RED:     test_markdown_table_cell_with_bold_renders_plain_text() — EC-5: `**x**` cell → row "x"
RED:     test_markdown_offsets_round_trip_with_unicode() — EC-6: content with é/emoji → slice(start,end)===text holds
GREEN:   implement extractor
REFACTOR: extract mapNodeToElement helper if file approaches budget
VERIFY:  pnpm --filter @usetheo/rag test -t "markdown element extractor"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Each kind extracted; `content.slice(start,end) === text` for text-bearing kinds — `pnpm --filter @usetheo/rag test -t "markdown element extractor"` exits 0.
- [ ] Pass: coverage ≥ 90% on `markdown-extractor.ts`.
- [ ] Pass: size — `markdown-extractor.ts` ≤ 500 lines.
- [ ] Pass: lint zero warnings — `pnpm --filter @usetheo/rag lint` exits 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -t "markdown element"` green; typecheck clean.

### T1.2 — HTML extractor (hast `position.offset`)

#### Objective
`HtmlElementExtractor` walks the hast tree (rehype-parse) emitting `title`(h1-h6→level), `code`(pre>code→language from class), `table`(→rows), `figure`(img→caption from alt), `text`(p) with `char_index`.

#### Why this step (action + reasoning)
1. **What this step does** — adds `html-extractor.ts` mirroring T1.1 over hast.
2. **Why it is necessary now** — HTML is the second native text format (Blueprint Q6); sharing the kind-mapping shape with markdown keeps the design DRY and validates the dispatcher with a second impl.

#### Evidence
`packages/core/src/domain/loaders/rehype-html-loader.ts:45-81` (existing hast walk; `HEADING_TAGS` branch at :62); Blueprint Q6 `Technique 2`.

#### Files to edit
```
packages/core/src/domain/elements/html-extractor.ts (NEW)
packages/core/src/domain/elements/html-extractor.test.ts (NEW) — RED tests
```

#### Deep file dependency analysis
- Imports `rehype-parse` + `unified` (existing deps), `Element` contract.

#### Deep Dives
- hast tag dispatch: `h1..h6`→`title`(level=N), `pre>code`→`code` (language from `class="language-x"`), `table`→`table`, `img`→`figure`(alt→caption), `p`→`text`.
- Positions from `node.position.start.offset`/`end.offset` (parse5 populates). EC-3 guard: skip nodes with null position (no throw). EC-5: `<td>` text = rendered plain text of child nodes.

#### Tasks
1. Parse → hast. 2. Walk element nodes, map by tagName. 3. Assign index/id.

#### TDD
```
RED:     test_html_h2_becomes_title_level_2()
RED:     test_html_pre_code_becomes_code_with_language()
RED:     test_html_table_becomes_table_rows()
RED:     test_html_img_becomes_figure_with_caption()
RED:     test_html_p_becomes_text() — slice(start,end) round-trips
RED:     test_html_node_without_position_is_skipped() — EC-3
RED:     test_html_td_with_inline_markup_renders_plain_text() — EC-5: <td><b>x</b></td> → "x"
GREEN:   implement
REFACTOR: share kind-builder helpers with markdown if a clean shared module emerges (else duplicate — DRY is about knowledge, not lines)
VERIFY:  pnpm --filter @usetheo/rag test -t "html element extractor"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Each tag mapped; `content.slice(start,end) === text` for text kinds — `pnpm --filter @usetheo/rag test -t "html element extractor"` exits 0.
- [ ] Pass: coverage ≥ 90%; size ≤ 500; lint clean.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -t "html element"` green; typecheck clean.

---

## Phase 2: Text + PDF extractors

**Objective:** Plain-text paragraph extraction + native PDF bbox extraction.

### T2.1 — Text extractor (paragraph split, char_index)

#### Objective
`TextElementExtractor` splits plain text into paragraph `text` elements on blank lines, each with a `char_index` covering the paragraph span.

#### Why this step (action + reasoning)
1. **What this step does** — adds `text-extractor.ts`: split on `\n\s*\n`, track running offset, emit `text` elements.
2. **Why it is necessary now** — text is the default format (D6) and the fallback for `POST /raw`/`POST /url`; it must exist for the dispatcher's default path.

#### Evidence
Blueprint Q6 (text char_index feasible); `_section-walk.ts:54-68` (existing offset-aware walking precedent).

#### Files to edit
```
packages/core/src/domain/elements/text-extractor.ts (NEW)
packages/core/src/domain/elements/text-extractor.test.ts (NEW) — RED tests
```

#### Deep Dives
- Offset tracking: compute each paragraph's `start` from cumulative length; `end = start + para.length`; assert `content.slice(start,end) === para`.
- Empty input → `[]` (no elements). Single paragraph → one `text` element.

#### Tasks
1. Split on blank-line regex preserving offsets. 2. Emit `text` elements with index/id.

#### TDD
```
RED:     test_text_two_paragraphs_becomes_two_text_elements() — slice round-trips for both
RED:     test_text_empty_input_yields_no_elements()
RED:     test_text_single_paragraph_one_element()
GREEN:   implement
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -t "text element extractor"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Paragraph offsets round-trip; empty → []; coverage ≥ 90%; size ≤ 500 — `pnpm --filter @usetheo/rag test -t "text element extractor"` exits 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -t "text element"` green; typecheck clean.

### T2.2 — PDF extractor (unpdf `extractTextItems` → bbox, y-flip per D5)

#### Objective
`PdfElementExtractor` reads PDF bytes via `unpdf.extractTextItems`, clusters line items into `title`/`text` elements, and emits `bbox` locations flipped to top-left/y-down (D5).

#### Why this step (action + reasoning)
1. **What this step does** — adds `pdf-extractor.ts` using `extractTextItems` (items expose `{str,x,y,width,height,hasEOL}`) + `getDocumentProxy` for page height; clusters items per line (via `hasEOL`) into elements; computes bbox per D5.
2. **Why it is necessary now** — PDF bbox is the discovery headline and is feasible at the multipart boundary where the buffer exists (D4); shipping it proves the native-coordinate technique.

#### Evidence
`node_modules/.pnpm/unpdf@1.6.2/node_modules/unpdf/dist/index.d.mts:103-126,168-169,181` (`extractTextItems`, `StructuredTextItem`, `getDocumentProxy`); Blueprint Q6 `Technique 2` + D5; existing `unpdf-loader.ts:32` (extractText precedent).

#### Files to edit
```
packages/core/src/domain/elements/pdf-extractor.ts (NEW)
packages/core/src/domain/elements/pdf-extractor.test.ts (NEW) — RED tests (small fixture PDF bytes)
packages/core/tests/fixtures/elements/sample.pdf (NEW) — tiny 1-page fixture (or generated buffer)
```

#### Deep file dependency analysis
- Imports `extractTextItems`, `getDocumentProxy`, `getResolvedPDFJS` from `unpdf` (existing dep). No external service.

#### Deep Dives
- Page height (EC-1 — MUST use full MediaBox): `const page = await pdf.getPage(n); const pageHeight = page.getViewport({ scale: 1 }).height` (equivalently `view[3]-view[1]`, NOT `view[3]` — pages with MediaBox `y0≠0` would y-flip wrong).
- y-flip (D5): `y0 = pageHeight - (item.y + item.height)`, `y1 = pageHeight - item.y`, `x0 = item.x`, `x1 = item.x + item.width`, `page = n` (1-indexed).
- EC-3 guard: skip items/nodes whose position/coords are missing rather than throwing.
- Line clustering: accumulate items until `hasEOL`; the line's bbox is the union of item bboxes; first line / large font → `title` (heuristic: font-size or first-line), rest → `text`. MVP: emit `text` per line; mark a `title` only when the line is a single short item at the top (keep simple; over-classification deferred).
- Edge cases: empty PDF page → skip; encrypted → `unpdf` throws → wrap in extractor error (caller best-effort).

#### Pseudo-code / Signatures
```pseudocode
extract({content /* Uint8Array */, documentId}):
  { totalPages, items } = await extractTextItems(content)  // items: StructuredTextItem[][] per page
  pdf = await getDocumentProxy(content)
  out = []; i = 0
  for p in 1..totalPages:
    pageHeight = heightOf(pdf, p)
    for line in groupByEOL(items[p-1]):
      bbox = unionFlip(line, pageHeight, p)   // D5 y-flip
      out.push({ kind:'text', text: line.text, location: bbox, index: i++, ... })
  return out

# Example (single line at PDF y=700,height=12 on a 792pt page):
# bbox => { page:1, x0:72, y0:792-(700+12)=80, x1:.., y1:792-700=92 }
```

#### Tasks
1. `extractTextItems(bytes)` → per-page items. 2. Group items by `hasEOL` into lines. 3. Compute flipped bbox (D5). 4. Emit elements with index/id.

#### TDD
```
RED:     test_pdf_single_line_bbox_is_top_left_flipped() — fixture with known coords → assert exact x0/y0/x1/y1 per D5 formula
RED:     test_pdf_nonzero_mediabox_y0_bbox_correct() — EC-1: fixture page with MediaBox y0≠0 → y-flip uses height=view[3]-view[1]
RED:     test_pdf_multipage_assigns_correct_page_numbers() — 2-page fixture → page 1 and 2 present
RED:     test_pdf_empty_page_skipped()
GREEN:   implement
REFACTOR: extract groupByEOL + unionFlip helpers
VERIFY:  pnpm --filter @usetheo/rag test -t "pdf element extractor"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] bbox matches the hand-computed D5 values for the fixture; pages 1-indexed — `pnpm --filter @usetheo/rag test -t "pdf element extractor"` exits 0.
- [ ] Pass: coverage ≥ 90% on `pdf-extractor.ts`; size ≤ 500; lint clean.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -t "pdf element"` green; typecheck clean.

---

## Phase 3: elements table + ElementsRepository

**Objective:** Persist + read elements, mirroring the chunks store.

### T3.1 — `elements` table + migration 0006

#### Objective
Add the `elements` table to the drizzle schema + generate migration 0006 (+ journal idx:6).

#### Why this step (action + reasoning)
1. **What this step does** — adds `export const elements = pgTable('elements', {...})` to `schema.ts` and runs `drizzle-kit generate`.
2. **Why it is necessary now** — persistence is required before the ingest writer (Phase 4) and the read API (Phase 5).

#### Evidence
`packages/core/src/infrastructure/db/schema.ts:271-290` (chunks table shape to mirror); `migrations/meta/_journal.json` (6 entries → append idx:6); Blueprint Q5 field mapping.

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add elements table
packages/core/src/infrastructure/db/migrations/0006_*.sql (NEW, generated)
packages/core/src/infrastructure/db/migrations/meta/0006_snapshot.json (NEW, generated)
packages/core/src/infrastructure/db/migrations/meta/_journal.json — append idx:6
```

#### Deep Dives
- Columns: `id text pk`, `document_id text notNull references documents(id) onDelete cascade`, `collection_id text notNull`, `index integer notNull`, `kind text notNull`, `text text` (nullable; null for figure), `location jsonb notNull` (the `ElementLocation`), `extra jsonb notNull default '{}'` (per-kind fields: level/language/rows/has_header/caption), `created_at timestamptz notNull defaultNow`.
- Unique index `elements_document_id_index` on `(document_id, index)` (cursor correctness — mirrors chunks `chunks_document_id_index`).
- Invariant: cascade delete with parent document (mirrors chunks).

#### Tasks
1. Define table + unique index. 2. `pnpm --filter @usetheo/rag exec drizzle-kit generate`. 3. Verify journal idx:6 appended.

#### TDD
```
RED:     test_elements_table_shape_test() — import schema; assert columns + unique index exist (drizzle introspection / type test)
GREEN:   add table + generate migration
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag exec drizzle-kit generate && pnpm -r typecheck
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] migration 0006 generated; journal has idx:6; `db:push` applies cleanly to the dev DB.
- [ ] Pass: size — schema.ts ≤ 500 lines (currently 364 + ~20) — `wc -l packages/core/src/infrastructure/db/schema.ts` < 500.

#### DoD
- [ ] `drizzle-kit generate` clean; typecheck clean.

### T3.2 — `ElementsRepository` (in-memory + pg) mirroring chunks-store

#### Objective
Read-only `ElementsRepository` with `listByDocumentId(docId,{limit,cursor})`, `getById(id)`, `deleteByDocumentId(docId)`, plus an ingest-only `insertMany(elements)`; in-memory (with `seed`) + pg impls.

#### Why this step (action + reasoning)
1. **What this step does** — adds `elements-store.ts` mirroring `chunks-store.ts` cursor algorithm + `insertMany` for the ingest writer.
2. **Why it is necessary now** — both the ingest writer (Phase 4) and the API (Phase 5) depend on it; in-memory enables fast unit/contract tests, pg the integration tests (DIP, Blueprint Q7).

#### Evidence
`packages/api/src/server/store/chunks-store.ts:35-72` (interface + cursor algorithm + in-memory seed); Blueprint Q7/D3.

#### Files to edit
```
packages/api/src/server/store/elements-store.ts (NEW) — interface + in-memory + pg + ElementRecord
packages/api/src/server/store/elements-store.test.ts (NEW) — RED unit (cursor, no-dup)
packages/api/tests/integration/elements-pg.integration.test.ts (NEW) — RED integration (pg round-trip)
```

#### Deep Dives
- `ElementRecord` ≈ `Element` flattened for storage row; `toElement(record)` rebuilds the discriminated union from `kind` + `extra` + `location`.
- Cursor: sort by `index`; `findIndex(e => e.index > cursor)`; `next_cursor = page.length===limit ? last.index : null` (identical to chunks).
- `insertMany`: single parameterized multi-row insert; idempotent per `(document_id,index)` (on conflict do nothing — re-ingest safety). **EC-2 guard:** `if (elements.length === 0) return 0;` BEFORE building the statement — a zero-row `INSERT ... VALUES` is malformed SQL.

#### Tasks
1. Define interface + `ElementRecord` + `toElement`. 2. In-memory impl + `seed`. 3. pg impl (insertMany + list + get + deleteByDocumentId). 

#### TDD
```
RED:     test_elements_inmemory_list_cursor_pagination_no_dup() — seed 4, page limit 2 twice, assert no overlap
RED:     test_elements_inmemory_get_by_id_and_404()
RED:     test_elements_inmemory_delete_by_document_id()
RED:     test_elements_insertMany_empty_is_noop() — EC-2: insertMany([]) returns 0, no SQL built
RED: test_elements_pg_insertMany_then_list_round_trips() (integration) — real Postgres
RED: test_elements_pg_insertMany_idempotent_on_conflict() (integration) — EC-4: same (doc,index) twice → no dup
RED: test_elements_pg_cascade_on_document_delete() (integration)
GREEN:   implement both impls
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test -t "elements"
```

#### Concurrency tests
(none — single-threaded). insertMany is a single statement; conflict handled by ON CONFLICT.

#### Acceptance Criteria
- [ ] Cursor pagination dup-free; getById 404; cascade delete verified against real PG — `pnpm --filter @usetheo/rag-api test -t "elements"` exits 0.
- [ ] Pass: coverage ≥ 90%; size ≤ 500; lint clean.

#### DoD
- [ ] in-memory + pg tests green; typecheck clean — `pnpm --filter @usetheo/rag-api test -t "elements" && pnpm -r typecheck`.

---

## Phase 4: Ingest wiring at the document-creation boundary

**Objective:** Extract + persist elements where the original bytes + mime are available (sole writer), with a runtime counter.

### T4.1 — `element-ingest.ts` orchestrator + wire into create paths

#### Objective
Add a thin `ingestElements(deps, {document, content|bytes, format})` orchestrator (calls extractor + `insertMany`, best-effort) and call it from `POST /v1/documents` (multipart), `POST /raw`, `POST /url`.

#### Why this step (action + reasoning)
1. **What this step does** — adds `packages/api/src/server/ingest/element-ingest.ts` and one call site per create path in `documents.ts`; increments `elements_extracted_total` / `elements_extract_failed_total`.
2. **Why it is necessary now** — this is the wiring triad caller (ADR D4): the only boundary with structure + buffer. Keeping the logic in a new module preserves the documents.ts size budget (Drawback row).

#### Evidence
`packages/api/src/server/handlers/documents.ts:138-146` (multipart buf+mime), `:404,463,579` (create paths); `collections.ts:39-65` (best-effort emit posture to mirror); D4/D6.

#### Files to edit
```
packages/api/src/server/ingest/element-ingest.ts (NEW) — orchestrator + format-from-mime (D6) + counter
packages/api/src/server/ingest/element-ingest.test.ts (NEW) — RED unit (dispatch + best-effort swallow)
packages/api/src/server/handlers/documents.ts — add one ingestElements call per create path (multipart/raw/url); inject deps
packages/api/tests/integration/elements-ingest.integration.test.ts (NEW) — RED: upload md → elements listed; counter non-zero
```

#### Deep file dependency analysis
- `element-ingest.ts` depends on the core `extractElements` dispatcher (Phase 0) + `ElementsRepository` (Phase 3) — both via interfaces (DIP).
- `documents.ts`: add an optional `elementIngest?` dep on `DocumentsRoutesDeps`; call it after the document row is created in each path. When `elementIngest` is undefined (existing tests), no-op (backward compat — mirrors `webhookDeps` optionality).

#### Deep Dives
- Best-effort: `try { await ingestElements(...) } catch { logger.warn; failedCounter++ }` — NEVER fails the 202/201 (D4).
- Format (D6): mime→format map for multipart; `content_format` field or `'text'` for raw; fetched content-type or `'text'` for url.
- Runtime metric: a module-level counter object exported + incremented (mirror existing metric patterns); asserted non-zero in the integration test (Global DoD runtime-metric proof).

#### Tasks
1. Implement orchestrator + counters. 2. Add optional dep + call sites in 3 create paths. 3. Wire format detection.

#### TDD
```
RED:     test_element_ingest_dispatches_markdown_and_persists() — stub repo, assert insertMany called with md elements
RED:     test_element_ingest_swallows_extractor_error() — extractor throws → no throw, failedCounter incremented
RED:     test_element_ingest_empty_document_no_failure() — EC-2: empty content → [] → insertMany noop, no failedCounter bump
RED: test_upload_markdown_document_then_list_elements() (integration) — POST then GET /elements returns elements; elements_extracted_total > 0
RED: test_element_ingest_idempotent_on_recreate() (integration) — EC-4: re-create same doc → same N elements, no dup
GREEN:   implement orchestrator + wire call sites
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test -t "element"
```

#### Concurrency tests
(none — single-threaded). Extraction is synchronous per-request; the counter is a simple in-process increment with no shared-mutation race in the single Node event loop.

#### Acceptance Criteria
- [ ] Upload→list works for markdown/html/text; PDF multipart yields bbox elements; create status codes UNCHANGED — `pnpm --filter @usetheo/rag-api test -t "element"` exits 0.
- [ ] `elements_extracted_total` observed non-zero in integration.
- [ ] Pass: documents.ts net growth < 30 lines (delegate to orchestrator); both files ≤ 500 (documents.ts pre-existing overflow tracked in ADR 0004 backlog — do not worsen materially).
- [ ] Pass: coverage ≥ 90% on element-ingest.ts; lint clean — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] all element ingest tests green; existing documents contract tests still green (no status regression) — `pnpm --filter @usetheo/rag-api test -t "element|documents"` exits 0.

### T4.2 — Re-extract on document update (PUT raw/url/file)

#### Objective
On the update paths (`PUT /v1/documents/{id}/raw`, `/url`, `/file`) delete old elements then re-extract (mirrors the existing chunk re-ingest).

#### Why this step (action + reasoning)
1. **What this step does** — calls `elementsRepo.deleteByDocumentId(id)` + `ingestElements(...)` in the three update paths.
2. **Why it is necessary now** — Unresolved Q3: stale elements after content replacement would lie about the document; the chunk path already deletes-then-reingests, so elements must match (consistency).

#### Evidence
`documents.ts:611-616` (PUT /raw deletes chunks then re-ingests), `:665-671` (PUT /url); `documents-content.ts:130-137` (PUT /file).

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — add delete+reextract in PUT raw/url
packages/api/src/server/handlers/documents-content.ts — add delete+reextract in PUT file
packages/api/tests/integration/elements-ingest.integration.test.ts — extend: re-upload replaces elements
```

#### Deep Dives
- Order: delete old elements BEFORE re-extract (avoid `(document_id,index)` conflict).

#### Tasks
1. Add delete+reextract to PUT raw/url/file.

#### TDD
```
RED: test_reupload_document_replaces_elements() (integration) — upload md, re-PUT different md, assert old elements gone + new present
GREEN:   wire delete+reextract
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test -t "element"
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Re-upload replaces elements; no stale rows; size budgets respected — `pnpm --filter @usetheo/rag-api test -t "element"` exits 0.

#### DoD
- [ ] integration green; documents/documents-content contract tests still green — `pnpm --filter @usetheo/rag-api test -t "element|documents"` exits 0.

---

## Phase 5: Read-only API

**Objective:** Expose elements read-only, mirroring chunks exactly.

### T5.1 — `ElementResponse` schema + `elements.ts` handler + `elements.routes.ts` + app wiring

#### Objective
Add `GET /v1/documents/{doc_id}/elements` (cursor) + `GET /v1/elements/{id}`, the `ElementResponse` schema (6-kind union), register-only OpenAPI defs, and composition wiring.

#### Why this step (action + reasoning)
1. **What this step does** — creates `handlers/elements.ts` (plain `app.get`) + `handlers/elements.routes.ts` (`createRoute`+`registerPath`, `bearerAuth`) + registers in `app.ts` with the `ElementsRepository`.
2. **Why it is necessary now** — this is the user-visible deliverable (the Goal metric); mirrors chunks (D3) so the cross-cutting concerns are already solved.

#### Evidence
`packages/api/src/server/handlers/chunks.ts:36-127` (full handler+route template); `documents.routes.ts` (rc.29 register-only co-location); `app.ts:292` (registerChunksRoutes call site); element contract `element.ts:32-40`.

#### Files to edit
```
packages/api/src/server/handlers/elements.ts (NEW) — registerElementsRoutes (plain app.get + 404 gate)
packages/api/src/server/handlers/elements.routes.ts (NEW) — createRoute defs (register-only)
packages/api/src/server/app.ts — import + call registerElementsRoutes(app, elementsRepo, documentsRepo)
packages/api/tests/integration/elements-api.integration.test.ts (NEW) — RED lifecycle (5 assertions)
```

#### Deep Dives
- `ElementResponseSchema` = the 6-kind union shaped for JSON (reuse `ElementSchema` from contract; `.passthrough()` not needed since it IS the contract).
- 404 gate: `documentsRepo.get(workspaceId, docId)` → 404; element `getById` → 404 + re-verify parent doc in workspace (cross-workspace 404, mirror chunks.ts:113-124).
- Cursor parse: `Number.parseInt`, 422 on non-finite (mirror chunks.ts:99-103).

#### Tasks
1. Route defs + registerPath. 2. Handlers (list + get) with gates. 3. Wire in app.ts.

#### TDD
```
RED: test_list_elements_by_document_paginated_no_dup() (integration)
RED: test_get_element_by_id_and_404() (integration)
RED: test_list_elements_unknown_document_404() (integration)
RED: test_cross_workspace_element_access_404() (integration)
RED: test_cursor_non_integer_422() (integration)
GREEN:   implement handler + routes + wiring
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test -t "elements api"
```

#### Concurrency tests
(none — single-threaded). Read-only path.

#### Acceptance Criteria
- [ ] 5 lifecycle assertions green; routes in `/v1/openapi.json` with `bearerAuth`.
- [ ] Pass: each new file ≤ 500; lint clean; coverage ≥ 90% — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] elements api tests green; typecheck + lint clean — `pnpm --filter @usetheo/rag-api test -t "elements api"` exits 0.

### T5.2 — Extend OpenAPI contract test with the 2 element routes

#### Objective
Add `['get','/v1/documents/{doc_id}/elements']` + `['get','/v1/elements/{id}']` to `ALL_V1_ROUTES`; bump the count assertion (36→38).

#### Why this step (action + reasoning)
1. **What this step does** — extends `openapi.contract.test.ts` so the new routes are asserted present + bearerAuth-protected + counted.
2. **Why it is necessary now** — the contract test is the drift net (rc.29 pattern); new routes must be registered there or the "no more, no fewer" count test fails.

#### Evidence
`packages/api/tests/contract/openapi.contract.test.ts:18-86` (ALL_V1_ROUTES + count test from rc.29).

#### Files to edit
```
packages/api/tests/contract/openapi.contract.test.ts — add 2 routes; count 36→38
```

#### Tasks
1. Append the 2 tuples. 2. Update the count expectation.

#### TDD
```
RED:     test_it.each asserts the 2 element routes present → fails before T5.1 registers them
RED:     test_count test expects 38 → fails until both registered
GREEN:   (already registered in T5.1) — this task makes the assertion explicit
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t openapi
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] openapi contract test green at 38 operations; both element routes bearerAuth-protected — `pnpm --filter @usetheo/rag-api test -t openapi` exits 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test -t openapi` green; typecheck clean.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | ElementExtractor DIP seam + dispatch | T0.1 | interface + dispatcher in core domain |
| 2 | Markdown char_index extraction | T1.1 | mdast position.offset extractor |
| 3 | HTML char_index extraction | T1.2 | hast position.offset extractor |
| 4 | Text char_index extraction | T2.1 | paragraph split extractor |
| 5 | PDF bbox extraction (native, D5) | T2.2 | unpdf extractTextItems + y-flip |
| 6 | elements persistence (table + migration) | T3.1 | drizzle table + migration 0006 |
| 7 | ElementsRepository (read + insert, cursor) | T3.2 | in-memory + pg, mirror chunks |
| 8 | Element extraction wired at boundary (sole writer) + runtime counter | T4.1 | element-ingest orchestrator + create-path call sites |
| 9 | Re-extract on document update | T4.2 | delete+reextract in PUT raw/url/file |
| 10 | Read-only API GET elements + GET element | T5.1 | handler + routes + app wiring, mirror chunks |
| 11 | OpenAPI contract coverage (register-only) | T5.1, T5.2 | createRoute+registerPath + it.each(38) |
| 12 | No status/behaviour regression on documents | T4.1, T4.2, Phase 6 | best-effort + existing contract tests stay green |
| 13 | Zero external-service dependency (Rule 9) | T2.2, D2 | unpdf/remark/rehype only |

**Coverage: 13/13 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` (with `THEORAG_PG_URI` set) green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint` + `pnpm --filter @usetheo/rag-api lint`
- [ ] File-size budget respected (per `rules/architecture.md`); new files ≤ 500; documents.ts not materially grown
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`
- [ ] Backward compatibility preserved — existing documents/chunks contract tests green; element deps optional in createApp — `pnpm --filter @usetheo/rag-api test -t "documents|chunks"` exits 0
- [ ] `/v1/openapi.json` lists 38 v1 operations including the 2 element routes (bearerAuth)
- [ ] **Runtime-metric proof** — `elements_extracted_total` observed non-zero in the ingest integration test
- [ ] **Plan archived** — move to `knowledge-base/plans/completed/` after `/review` READY_TO_MERGE + PR merge

## Failure scenarios (when I/O external)

The plan touches Postgres (persistence) but introduces no new external network service (extraction is in-process; Rule 9). Postgres failure modes:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:elements` (DB) | `insertMany` fails (e.g., connection drop) during element ingest | integration test stubs repo `insertMany` to reject | best-effort: document create still returns 201/202; `elements_extract_failed_total` increments; no partial-state crash (D4) |
| `postgres:elements` (DB) | parent document deleted mid-read | integration: delete doc then GET elements | cascade removed elements; list returns `{items:[],next_cursor:null}` or 404 on the parent-doc gate |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the full elements pipeline in a real workload.

### Execution
```
THEORAG_PG_URI="postgresql://therag:therag@localhost:5433/therag" pnpm -r test
pnpm -r typecheck
pnpm --filter @usetheo/rag lint && pnpm --filter @usetheo/rag-api lint
```

### Acceptance Criteria
- [ ] All suites green (core unit extractors + api integration + contract) — `pnpm -r test` exits 0
- [ ] Coverage ≥ 90% on changed files (extractors: 100% on the slice-round-trip paths) — `pnpm -r coverage` ≥ 90
- [ ] Zero type errors / zero lint warnings — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint`
- [ ] Runtime-metric proof — `elements_extracted_total` non-zero in the ingest integration test
- [ ] Failure scenarios green — both Postgres rows exercised — `pnpm --filter @usetheo/rag-api test -t "element"` exits 0
- [ ] `/v1/openapi.json` = 38 operations; both element routes present + bearerAuth; healthz still exempt

### If Validation Fails
1. Separate plan-caused failures from pre-existing. 2. Fix plan-caused. 3. Re-run. 4. Log pre-existing in the PR description.
